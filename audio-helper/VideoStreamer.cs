// Captura de tela + conversão na GPU + H.264 por hardware (Media Foundation).
// Tudo fica na placa de vídeo: textura capturada -> VideoProcessor (escala + BGRA->NV12) -> encoder.
// Saída: quadros H.264 Annex B num ritmo fixo (ex.: 60 fps), enviados ao app pelo stdout.
// Captura: Windows Graphics Capture (WGC) no Windows 11; DXGI Desktop Duplication no Windows 10,
// porque lá o WGC desenha uma borda amarela ao redor da tela transmitida que não dá para tirar
// (IsBorderRequired só existe a partir do Windows 11).
using System.Diagnostics;
using System.Runtime.InteropServices;
using SharpGen.Runtime;
using Vortice;
using Vortice.Direct3D;
using Vortice.Direct3D11;
using Vortice.DXGI;
using Vortice.Mathematics;
using Vortice.MediaFoundation;
using Windows.Foundation.Metadata;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using WinRT;

// Crop*: área da tela a transmitir, em frações (0..1) da imagem capturada (padrão: tudo)
record VideoTarget(string Type, long Hwnd, int X, int Y, double CropX = 0, double CropY = 0, double CropW = 1, double CropH = 1);

sealed unsafe class VideoStreamer : IDisposable
{
    // ---------------------------------------------------------------- GUIDs de Media Foundation
    static readonly Guid MT_MAJOR_TYPE = new("48eba18e-f8c9-4687-bf11-0a74c9f96a8f");
    static readonly Guid MT_SUBTYPE = new("f7e34c9a-42e8-4714-b74b-cb29d72c35e5");
    static readonly Guid MT_AVG_BITRATE = new("20332624-fb0d-4d9e-bd0d-cbf6786c102e");
    static readonly Guid MT_FRAME_SIZE = new("1652c33d-d6b2-4012-b834-72030849a37d");
    static readonly Guid MT_FRAME_RATE = new("c459a2e8-3d2c-4e44-b132-fee5156c7bb0");
    static readonly Guid MT_INTERLACE_MODE = new("e2724bb8-e676-4806-b4b2-a8d6efb44ccd");
    static readonly Guid MT_PIXEL_ASPECT_RATIO = new("c6376a1e-8d0a-4027-be45-6d9a0ad39bb6");
    static readonly Guid MT_MPEG2_PROFILE = new("ad76a80b-2d5c-4e0b-b375-64e520137036");
    static readonly Guid MT_MPEG_SEQUENCE_HEADER = new("3c036de7-3ad0-4c9e-9216-ee6d6ac21cb3");
    static readonly Guid MT_YUV_MATRIX = new("3e23d450-2c75-4d25-a00e-b91670d12327");
    static readonly Guid MT_VIDEO_NOMINAL_RANGE = new("c21b8ee5-b956-4071-8daf-325edf5cab11");
    static readonly Guid MT_VIDEO_PRIMARIES = new("dbfbe4d7-0740-4ee0-8192-850ab0e21935");
    static readonly Guid MT_TRANSFER_FUNCTION = new("5fb0fce9-be5c-4935-a811-ec838f8eed93");
    static readonly Guid MediaType_Video = new("73646976-0000-0010-8000-00AA00389B71");
    static readonly Guid VideoFormat_NV12 = new("3231564E-0000-0010-8000-00AA00389B71");
    static readonly Guid VideoFormat_H264 = new("34363248-0000-0010-8000-00AA00389B71");
    static readonly Guid VideoFormat_HEVC = new("43564548-0000-0010-8000-00AA00389B71"); // 'HEVC'
    static readonly Guid VideoFormat_AV1 = new("31305641-0000-0010-8000-00AA00389B71");  // 'AV01'
    static readonly Guid MFT_CATEGORY_VIDEO_ENCODER = new("f79eac7d-e545-4387-bdee-d647d7bde42a");
    static readonly Guid TRANSFORM_ASYNC_UNLOCK = new("e5666d6b-3422-4eb6-a421-da7db1f8e207");
    static readonly Guid MFT_ENUM_ADAPTER_LUID = new("1d39518c-e220-4da8-a07f-ba172552d6b1");
    static readonly Guid MFT_FRIENDLY_NAME = new("314ffbae-5b41-4c95-9c19-4e7d586face3");
    static readonly Guid SampleExtension_CleanPoint = new("9cdf01d8-a0f0-43ba-b077-eaa06cbd728a");

    static readonly Guid CODECAPI_RateControlMode = new("1c0608e9-370c-4710-8a58-cb6181c42423");
    static readonly Guid CODECAPI_MeanBitRate = new("f7222374-2144-4815-b550-a37f8e12ee52");
    static readonly Guid CODECAPI_BufferSize = new("0db96574-b6a4-4c8b-8106-3773de0310cd");
    static readonly Guid CODECAPI_GOPSize = new("95f31b26-95a4-41aa-9303-246a7fc6eef1");
    static readonly Guid CODECAPI_BPictureCount = new("8d390aac-dc5c-4200-b57f-814d04babab2");
    static readonly Guid CODECAPI_LowLatencyMode = new("9c27891a-ed7a-40e1-88e8-b22727a024ee");
    static readonly Guid CODECAPI_ForceKeyFrame = new("398c1b98-8353-475a-9ef2-8f265d260345");
    static readonly Guid CODECAPI_QualityVsSpeed = new("98332df8-03cd-476b-89fa-3f9e442dec9f");
    static readonly Guid CODECAPI_VideoMinQP = new("0ee22c6a-a37c-4568-b5f1-9d4c2b3ab886");
    static readonly Guid IID_ICodecAPI = new("901db4c7-31ce-41a2-85dc-8fa0bf41b8da");

    const int MF_E_TRANSFORM_STREAM_CHANGE = unchecked((int)0xC00D6D61);
    const int MF_E_TRANSFORM_NEED_MORE_INPUT = unchecked((int)0xC00D6D72);

    // ---------------------------------------------------------------- estado
    readonly int fps;
    int bitrateKbps;
    public int Width { get; private set; }
    public int Height { get; private set; }
    public string EncoderName { get; private set; } = "";
    /// <summary>Placa de vídeo em que a captura e a conversão rodam (aparece no diagnóstico).</summary>
    public string AdapterName { get; private set; } = "";
    /// <summary>Piso de QP aceito pelo encoder (0 = sem piso).</summary>
    public int MinQp { get; private set; }

    ID3D11Device device = null!;
    ID3D11DeviceContext context = null!;
    ID3D11VideoDevice videoDevice = null!;
    ID3D11VideoContext videoContext = null!;
    readonly object gpuLock; // (a versão leve usa a mesma trava da principal: as duas dividem a placa e a imagem)

    // captura
    GraphicsCaptureItem item = null!;
    Direct3D11CaptureFramePool framePool = null!;
    // Cópias da tela na fila do Windows, do tamanho da captura (em 4K, 32 MB cada; em HDR, 64 MB). Cada imagem é
    // convertida e devolvida na hora, então uma basta. Eram três. Medido em 2026-12-26 com a placa a 94-99%, 1 contra 2:
    // mesmo ritmo, nenhum quadro perdido e nenhuma imagem rasgada (também em HDR, no jeito antigo e com a janela mudando
    // de tamanho).
    // TELA_TEST_POOL: outro número, para comparar nas medições.
    static readonly int PoolBuffers = int.TryParse(Environment.GetEnvironmentVariable("TELA_TEST_POOL"), out var pb) && pb is >= 1 and <= 6 ? pb : 1;
    GraphicsCaptureSession session = null!;
    IDirect3DDevice winrtDevice = null!;
    Windows.Graphics.SizeInt32 poolSize;
    // A imagem que chega é convertida NA HORA para `image` (NV12, já no tamanho da transmissão) e devolvida ao Windows. Antes
    // ficava guardada uma cópia dela em tamanho cheio (em 4K, 32 MB da placa; em HDR, 64 MB) para converter depois.
    ID3D11Texture2D? image;             // última imagem, pronta para o encoder (a versão leve também sai dela)
    ID3D11VideoProcessorOutputView? imageOut;
    bool imageReady;
    // Cópia da tela inteira, só quando a conversão tem de ser a cada quadro: na duplicação da área de trabalho (o mouse é
    // desenhado por cima e o recorte segue a janela) ou se a placa não aceitar converter direto da captura (keepFrames).
    ID3D11Texture2D? latest;
    bool latestKept;                    // a captura atual usa a cópia acima
    bool keepFrames = Environment.GetEnvironmentVariable("TELA_KEEP_FRAMES") == "1";
    int latestW, latestH;               // tamanho da captura
    Format latestFormat;
    int contentW, contentH;             // área útil (janela pode ser menor que a textura)
    VideoTarget? tgt;                   // alvo atual (com o recorte de área, se houver)
    long capturedFrames;

    // captura por DXGI Desktop Duplication (Windows 10, ou TELA_CAPTURE=dxgi)
    bool useDd;
    IDXGIOutputDuplication? dup;
    Thread? ddThread;
    volatile bool ddRunning;
    RawRect ddDesktop;                  // posição do monitor na área de trabalho (pixels)
    IntPtr ddMonitor;
    IntPtr ddHwnd;                      // janela transmitida: captura o monitor dela e recorta
    RECT ddWinRect;                     // último retângulo válido da janela
    bool windowGone;
    CursorOverlay? cursor;              // a duplicação não inclui o mouse: desenhamos nós
    const int DXGI_ERROR_WAIT_TIMEOUT = unchecked((int)0x887A0027);
    const int DXGI_ERROR_ACCESS_LOST = unchecked((int)0x887A0026);

    /// Windows 11+: dá para pedir ao WGC que não desenhe a borda. No Windows 10 a propriedade não existe.
    public static readonly bool BorderRemovable = CheckBorderRemovable();
    static bool CheckBorderRemovable()
    {
        try { return ApiInformation.IsPropertyPresent("Windows.Graphics.Capture.GraphicsCaptureSession", "IsBorderRequired"); }
        catch { return false; }
    }
    public string CaptureMode => testPatternBlocks > 0 ? "pattern" : useDd ? "dxgi" : "wgc";

    // conversão
    ID3D11VideoProcessorEnumerator? vpEnum;
    ID3D11VideoProcessor? vp;
    ID3D11VideoProcessorInputView? vpIn;
    // Texturas de entrada do encoder. Quase sempre só uma ou duas estão em uso: começa com 3 e cria mais (até 6, uma por
    // vez) só quando o encoder atrasa e segura as que existem. Antes eram sempre 6 (em 4K, 12 MB da placa cada uma).
    const int Ring = 6;
    static readonly int RingStart = int.TryParse(Environment.GetEnvironmentVariable("TELA_TEST_RING"), out var rs) ? Math.Clamp(rs, 3, Ring) : 3;
    int ringN = RingStart;  // quantas existem agora
    int ringMax = Ring;     // desce se a placa recusar mais uma (sem memória): segue com as que tem
    readonly ID3D11Texture2D[] nv12 = new ID3D11Texture2D[Ring];
    readonly ID3D11VideoProcessorOutputView[] vpOut = new ID3D11VideoProcessorOutputView[Ring];
    int ringIndex;

    // encoder
    IMFTransform encoder = null!;
    IMFMediaEventGenerator events = null!;
    IMFDXGIDeviceManager deviceManager = null!;
    IntPtr codecApi;
    byte[]? sequenceHeader;
    int needInput;
    int inFlight;   // quadros entregues ao encoder que ele ainda não devolveu

    // HDR
    bool hdr;
    HdrToneMapper? toneMapper;
    long toneMappedAt = -1;             // capturedFrames da última conversão HDR -> SDR
    DirectXPixelFormat poolFormat = DirectXPixelFormat.B8G8R8A8UIntNormalized;
    volatile bool forceKey = true;
    volatile bool running;
    Thread? tickThread, eventThread;

    // estatísticas
    long statFrames, statBytes, statDropped, statCaptured, statKeys;
    double statLatency;
    readonly Dictionary<long, long> submitTicks = new();
    readonly Stopwatch clock = Stopwatch.StartNew();

    // o app não deu conta de ler um quadro (fila de saída cheia): os próximos quadros dependem
    // dele, então pula tudo até o próximo keyframe (e pede um)
    volatile bool dropUntilKey;

    // H.265 (HEVC): mesma imagem com bem menos bits; só quando todos que assistem decodificam.
    // AV1: ainda melhor (placas RTX 40 / RX 7000 / Intel Arc codificam); idem
    readonly string codec;
    bool hevc => codec == "hevc";
    bool av1 => codec == "av1";
    Guid OutSubtype => av1 ? VideoFormat_AV1 : hevc ? VideoFormat_HEVC : VideoFormat_H264;
    public string Codec => codec;
    string CodecLabel => av1 ? "AV1" : hevc ? "H.265" : "H.264";

    public VideoStreamer(int fps, int bitrateKbps, string codec = "h264")
    {
        this.fps = fps;
        this.bitrateKbps = bitrateKbps;
        this.codec = codec == "hevc" || codec == "av1" ? codec : "h264";
        gpuLock = new();
    }

    /// Versão leve (2ª qualidade) da transmissão `main`: sem captura própria, ver StartLight.
    public VideoStreamer(VideoStreamer main, int fps, int bitrateKbps)
    {
        this.main = main;
        this.fps = fps;
        this.bitrateKbps = bitrateKbps;
        codec = main.codec;
        gpuLock = main.gpuLock;
    }

    // Versão leve (a 2ª qualidade da "Nativa direta", para miniaturas e amigos de rede fraca): um segundo encoder, menor,
    // que reduz a MESMA imagem que a principal já converteu (`image`). Antes ela abria outra captura completa da
    // tela, com as mesmas cópias em tamanho cheio (uns 130 MB de memória da placa em 4K) só para gerar 540 linhas.
    // Os quadros saem como pacote 5 (o principal é o 3); avisos e estatísticas ficam por conta da principal, e uma falha
    // aqui não derruba a transmissão (vira "video-light-error").
    readonly VideoStreamer? main;
    bool light => main != null;
    VideoStreamer Source => main ?? this;   // de quem é a imagem capturada
    int encoderIndex;                       // encoder usado (posição na lista do Windows)
    byte PacketType => light ? (byte)5 : (byte)3;
    void Say(object msg) { if (!light) Program.SendJson(msg); }
    Action? droppedHandler;

    // ================================================================ início
    public void Start(VideoTarget target, int maxW, int maxH)
    {
        // cada etapa com nome: "erro não especificado" sozinho não ajuda a descobrir o problema
        Step("iniciar Media Foundation", () => MediaFactory.MFStartup(false).CheckError());

        // Tenta cada combinação (encoder, placa) até uma funcionar. Em PCs com vídeo integrado
        // ativo, a "primeira placa" do Windows pode ser a integrada enquanto o encoder é o da
        // NVIDIA/AMD: misturar as duas dá E_FAIL ("erro não especificado").
        var attempts = BuildAttempts(TargetMonitor(target));
        if (attempts.Count == 0) throw new Exception($"Nenhum encoder {CodecLabel} por hardware encontrado na placa de vídeo");
        var errors = new List<string>();
        foreach (var (encIndex, adapter) in attempts)
        {
            try
            {
                // teste: simula a primeira combinação falhando (como a placa errada no PC do amigo)
                if (errors.Count == 0 && Environment.GetEnvironmentVariable("TELA_TEST_FAILFIRST") == "1")
                    throw new Exception("falha simulada (teste)");
                nvidia = adapter.VendorId == 0x10DE;
                StartWith(encIndex, adapter, target, maxW, maxH);
                AdapterName = adapter.Desc;
                encoderIndex = encIndex;
                // só agora (o diagnóstico cria instâncias temporárias que não podem roubar o aviso)
                droppedHandler = () => { dropUntilKey = true; forceKey = true; };
                Program.OnVideoDropped = droppedHandler;
                // (com o motivo de cada tentativa que falhou: antes o diagnóstico só dizia o número da que deu certo)
                if (errors.Count > 0)
                {
                    string why = string.Join(" | ", errors);
                    if (why.Length > 600) why = why[..600] + "...";
                    Say(new { type = "warn", message = $"Captura nativa funcionou na tentativa {errors.Count + 1}: {adapter.Desc} (antes: {why})" });
                }
                return;
            }
            catch (Exception ex)
            {
                errors.Add($"[{adapter.Desc}] {ex.Message}");
                ReleaseAll();
            }
        }
        throw new Exception(string.Join(" | ", errors));
    }

    /// Liga a versão leve em cima da captura da principal: a mesma placa, a mesma imagem e um encoder menor.
    public void StartLight(int maxW, int maxH)
    {
        var m = main ?? throw new Exception("sem transmissão principal");
        nvidia = m.nvidia;
        lock (gpuLock)
        {
            if (!m.running || m.device == null) throw new Exception("a captura não está ligada");
            // referências próprias: a principal pode ser desligada antes desta
            device = m.device.QueryInterface<ID3D11Device>();
            context = m.context.QueryInterface<ID3D11DeviceContext>();
            videoDevice = m.videoDevice.QueryInterface<ID3D11VideoDevice>();
            videoContext = m.videoContext.QueryInterface<ID3D11VideoContext>();
        }
        AdapterName = m.AdapterName;
        // a mesma proporção da principal (se a janela mudou de tamanho, as faixas pretas ficam iguais nas duas)
        double scale = Math.Min(1.0, Math.Min((double)maxW / m.Width, (double)maxH / m.Height));
        Width = Math.Max(64, (int)(m.Width * scale) & ~1);
        Height = Math.Max(64, (int)(m.Height * scale) & ~1);
        Step("criar texturas de conversão", CreateOutputTextures);
        StartEncoder(OpenEncoder(m.encoderIndex));
        droppedHandler = () => { dropUntilKey = true; forceKey = true; };
        Program.OnVideoDroppedLight = droppedHandler;
    }

    /// Diagnóstico: placas, encoders e a ordem em que seriam tentados.
    public static object Diagnose()
    {
        MediaFactory.MFStartup(false).CheckError();
        var v = new VideoStreamer(60, 1000);
        var adapters = ListAdapters();
        var encoders = v.ListEncoders();
        var primary = MonitorFromPoint(new POINT { x = 0, y = 0 }, 1 /*MONITOR_DEFAULTTOPRIMARY*/);
        return new
        {
            adapters = adapters.Select(a => new { a.Desc, vendor = $"{a.VendorId:X4}", vramMB = a.Vram / 1048576, luid = a.Luid }),
            encoders = encoders.Select(e => new { e.Index, e.Name, vendor = $"{e.VendorId:X4}", luid = e.Luid }),
            monitorOn = MonitorOwnerLuid(primary), // LUID da placa em que o monitor principal está ligado
            attempts = v.BuildAttempts(primary).Select(t => $"{encoders[t.encIndex].Name} + {t.adapter.Desc}"),
            hevcEncoders = new VideoStreamer(60, 1000, "hevc").ListEncoders().Select(e => e.Name),
            av1Encoders = new VideoStreamer(60, 1000, "av1").ListEncoders().Select(e => e.Name),
        };
    }

    record AdapterInfo(long Luid, uint VendorId, string Desc, ulong Vram);
    record EncoderInfo(int Index, string Name, long Luid, uint VendorId);

    static readonly Guid MFT_ENUM_HARDWARE_VENDOR_ID = new("3aecb0cc-035b-4bcc-8185-2b8d551ef3af");

    static List<AdapterInfo> ListAdapters()
    {
        var list = new List<AdapterInfo>();
        using var factory = DXGI.CreateDXGIFactory1<IDXGIFactory1>();
        for (uint i = 0; factory.EnumAdapters1(i, out var a).Success; i++)
        {
            using (a)
            {
                var d = a.Description1;
                if (d.VendorId == 0x1414) continue; // "Microsoft Basic Render Driver" (software)
                long l = ((long)d.Luid.HighPart << 32) | d.Luid.LowPart;
                list.Add(new AdapterInfo(l, d.VendorId, d.Description.Trim(), (ulong)d.DedicatedVideoMemory));
            }
        }
        return list;
    }

    /// A placa com mais memória própria (para o "Uso do PC").
    public static (long Luid, string? Name, double Vram) MainCard()
    {
        var a = ListAdapters().OrderByDescending(x => x.Vram).FirstOrDefault();
        return a == null ? (0, null, 0) : (a.Luid, a.Desc, a.Vram);
    }

    List<EncoderInfo> ListEncoders()
    {
        var result = new List<EncoderInfo>();
        var arr = EnumEncoderActivates(OutSubtype, out uint count);
        for (int i = 0; i < count; i++)
        {
            using var a = new IMFActivate(Marshal.ReadIntPtr(arr, i * IntPtr.Size));
            long luid = 0; uint vendor = 0; string name = "H.264 HW";
            try { luid = (long)a.GetUInt64(MFT_ENUM_ADAPTER_LUID); } catch { }
            try { name = a.GetAllocatedString(MFT_FRIENDLY_NAME); } catch { }
            try
            {
                var v = a.GetAllocatedString(MFT_ENUM_HARDWARE_VENDOR_ID); // ex.: "VEN_10DE"
                if (v.StartsWith("VEN_")) vendor = Convert.ToUInt32(v[4..], 16);
            }
            catch { }
            result.Add(new EncoderInfo(i, name, luid, vendor));
        }
        Marshal.FreeCoTaskMem(arr);
        return result;
    }

    static IntPtr EnumEncoderActivates(Guid subtype, out uint count)
    {
        var input = new RegisterTypeInfo { GuidMajorType = MediaType_Video, GuidSubtype = VideoFormat_NV12 };
        var output = new RegisterTypeInfo { GuidMajorType = MediaType_Video, GuidSubtype = subtype };
        MediaFactory.MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER,
            (uint)(EnumFlag.EnumFlagHardware | EnumFlag.EnumFlagSortandfilter),
            input, output, out IntPtr arr, out count);
        return arr;
    }

    List<(int encIndex, AdapterInfo adapter)> BuildAttempts(IntPtr hmon) => OrderAttempts(ListAdapters(), ListEncoders(), MonitorOwnerLuid(hmon));

    /// Placa dedicada: 1 GB ou mais de memória própria (o vídeo integrado do processador informa bem menos).
    const ulong DedicatedMinVram = 1UL << 30;

    /// Ordem das tentativas (encoder, placa):
    /// 0) a placa em que o monitor transmitido está ligado, quando ela é dedicada, com os encoders dela (mesmo LUID;
    ///    depois os do mesmo fabricante). Num PC com o vídeo integrado do processador ligado, o encoder da integrada
    ///    aparecia primeiro e a captura ia para ela (o Doge, 2026-11-22: RTX 4070 SUPER + a Radeon do Ryzen; jogo em
    ///    tela cheia dava 0 quadros capturados e a integrada travou ao desligar o encoder). Notebook com a tela ligada
    ///    na integrada: esta regra não vale e fica a ordem de sempre;
    /// 1) encoder + placa com o mesmo LUID;
    /// 2) placas do mesmo fabricante do encoder (a com mais memória primeiro);
    /// 3) qualquer combinação.
    static List<(int encIndex, AdapterInfo adapter)> OrderAttempts(List<AdapterInfo> adapterList, List<EncoderInfo> encoders, long ownerLuid)
    {
        var adapters = adapterList.OrderByDescending(a => a.Vram).ToList();
        var attempts = new List<(int, AdapterInfo)>();
        void Add(int e, AdapterInfo a) { if (!attempts.Any(x => x.Item1 == e && x.Item2.Luid == a.Luid)) attempts.Add((e, a)); }
        var owner = ownerLuid == 0 ? null : adapters.FirstOrDefault(a => a.Luid == ownerLuid);
        if (owner != null && owner.Vram >= DedicatedMinVram)
        {
            foreach (var e in encoders.Where(e => e.Luid == owner.Luid)) Add(e.Index, owner);
            foreach (var e in encoders.Where(e => e.Luid == 0 && e.VendorId == owner.VendorId)) Add(e.Index, owner);
            // (e as outras dedicadas antes da integrada: no PC do Doge a RTX aparece duas vezes para o Windows)
            foreach (var e in encoders.Where(e => e.VendorId != 0))
                foreach (var a in adapters.Where(a => a.Vram >= DedicatedMinVram && a.VendorId == e.VendorId)) Add(e.Index, a);
        }
        foreach (var e in encoders.Where(e => e.Luid != 0))
            foreach (var a in adapters.Where(a => a.Luid == e.Luid)) Add(e.Index, a);
        foreach (var e in encoders.Where(e => e.VendorId != 0))
            foreach (var a in adapters.Where(a => a.VendorId == e.VendorId)) Add(e.Index, a);
        foreach (var e in encoders)
            foreach (var a in adapters) Add(e.Index, a);
        return attempts;
    }

    /// LUID da placa em que o monitor está ligado (0 = não achou).
    internal static long MonitorOwnerLuid(IntPtr hmon)
    {
        if (hmon == IntPtr.Zero) return 0;
        try
        {
            using var factory = DXGI.CreateDXGIFactory1<IDXGIFactory1>();
            for (uint i = 0; factory.EnumAdapters1(i, out var a).Success; i++)
            {
                using (a)
                {
                    for (uint j = 0; a.EnumOutputs(j, out IDXGIOutput? o).Success; j++)
                    {
                        using (o)
                        {
                            if (o!.Description.Monitor != hmon) continue;
                            var d = a.Description1;
                            return ((long)d.Luid.HighPart << 32) | d.Luid.LowPart;
                        }
                    }
                }
            }
        }
        catch (Exception ex) { Log("placa do monitor: " + ex.Message); }
        return 0;
    }

    /// Monitor do alvo (a janela: o monitor em que ela está).
    static IntPtr TargetMonitor(VideoTarget target)
    {
        IntPtr hwnd = target.Type == "window" ? new IntPtr(target.Hwnd) : IntPtr.Zero;
        return hwnd != IntPtr.Zero
            ? MonitorFromWindow(hwnd, 2)
            : MonitorFromPoint(new POINT { x = target.X, y = target.Y }, 2);
    }

    /// Teste da ordem (AudioHelper.exe --selftest-order): casos de mentira, sem placa nenhuma; imprime JSON.
    public static string SelfTestOrder()
    {
        const ulong GB = 1UL << 30;
        string Run(List<AdapterInfo> ads, List<EncoderInfo> encs, long owner) =>
            string.Join(" ; ", OrderAttempts(ads, encs, owner).Select(t => $"{encs[t.encIndex].Name}+{t.adapter.Desc}"));
        // o PC do Doge: Radeon integrada (encoders AMD primeiro na lista do Windows) + RTX dedicada (duas vezes, LUIDs
        // diferentes), monitor na RTX
        var doge = new List<AdapterInfo> { new(1, 0x10DE, "RTX", 12 * GB), new(2, 0x1002, "Radeon", 485UL << 20), new(3, 0x10DE, "RTX-b", 12 * GB) };
        var dogeEnc = new List<EncoderInfo> { new(0, "AMD", 0, 0x1002), new(1, "AMD2", 0, 0x1002), new(2, "NV", 0, 0x10DE) };
        // notebook: tela na Intel integrada, NVIDIA dedicada
        var note = new List<AdapterInfo> { new(10, 0x8086, "Intel", 128UL << 20), new(11, 0x10DE, "RTX", 6 * GB) };
        var noteEnc = new List<EncoderInfo> { new(0, "QSV", 0, 0x8086), new(1, "NV", 0, 0x10DE) };
        // uma placa só
        var one = new List<AdapterInfo> { new(20, 0x10DE, "RTX", 8 * GB) };
        var oneEnc = new List<EncoderInfo> { new(0, "NV", 0, 0x10DE) };
        return System.Text.Json.JsonSerializer.Serialize(new
        {
            doge = Run(doge, dogeEnc, 1),
            dogeOther = Run(doge, dogeEnc, 3),
            dogeUnknown = Run(doge, dogeEnc, 0),
            notebook = Run(note, noteEnc, 10),
            single = Run(one, oneEnc, 20),
        });
    }

    /// Pega o encoder na posição `encIndex` da lista do Windows (ainda sem ligar).
    IMFActivate OpenEncoder(int encIndex)
    {
        IMFActivate activate = null!;
        Step($"abrir o encoder {CodecLabel}", () =>
        {
            var arr = EnumEncoderActivates(OutSubtype, out uint count);
            for (int i = 0; i < count; i++)
            {
                var a = new IMFActivate(Marshal.ReadIntPtr(arr, i * IntPtr.Size));
                if (i == encIndex)
                {
                    activate = a;
                    try { EncoderName = a.GetAllocatedString(MFT_FRIENDLY_NAME); } catch { EncoderName = "H.264 HW"; }
                }
                else a.Dispose();
            }
            Marshal.FreeCoTaskMem(arr);
            if (activate == null) throw new Exception("encoder sumiu da lista");
        });
        return activate;
    }

    void StartWith(int encIndex, AdapterInfo adapter, VideoTarget target, int maxW, int maxH)
    {
        var activate = OpenEncoder(encIndex);
        try
        {
            Step($"abrir a placa de vídeo ({adapter.Desc})", () => CreateDevice(adapter.Luid));
            tgt = target;
            Step("iniciar a captura da tela/janela", () => StartCapture(target));

            // tamanho de saída: cabe em maxW x maxH mantendo proporção, sempre par (só a área escolhida)
            double srcW = Math.Max(64, poolSize.Width * target.CropW), srcH = Math.Max(64, poolSize.Height * target.CropH);
            double scale = Math.Min(1.0, Math.Min(maxW / srcW, maxH / srcH));
            Width = Math.Max(64, (int)(srcW * scale) & ~1);
            Height = Math.Max(64, (int)(srcH * scale) & ~1);

            Step("criar texturas de conversão", CreateOutputTextures);
        }
        catch
        {
            // a tentativa falhou antes de o encoder ser criado: solta a referência a ele
            try { activate.Dispose(); } catch { }
            throw;
        }
        StartEncoder(activate);
    }

    /// Configura o encoder e liga as duas threads (a que entrega quadros e a que recebe o vídeo pronto).
    void StartEncoder(IMFActivate activate)
    {
        Step("configurar o encoder da placa de vídeo (se estiver no limite de sessões de codificação, " +
             "feche OBS, gravação da NVIDIA ou outros apps que gravam a tela)", () => CreateEncoder(activate));

        running = true;
        eventThread = new Thread(EventLoop) { IsBackground = true, Priority = ThreadPriority.Highest, Name = "enc-events" };
        eventThread.Start();
        tickThread = new Thread(TickLoop) { IsBackground = true, Priority = ThreadPriority.Highest, Name = "enc-tick" };
        tickThread.Start();
    }

    (IMFActivate activate, long luid) FindHardwareEncoder()
    {
        var input = new RegisterTypeInfo { GuidMajorType = MediaType_Video, GuidSubtype = VideoFormat_NV12 };
        var output = new RegisterTypeInfo { GuidMajorType = MediaType_Video, GuidSubtype = VideoFormat_H264 };
        MediaFactory.MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER,
            (uint)(EnumFlag.EnumFlagHardware | EnumFlag.EnumFlagSortandfilter),
            input, output, out IntPtr arr, out uint count);
        if (count == 0) throw new Exception("Nenhum encoder H.264 por hardware encontrado");
        IMFActivate? chosen = null;
        long luid = 0;
        for (int i = 0; i < count; i++)
        {
            var a = new IMFActivate(Marshal.ReadIntPtr(arr, i * IntPtr.Size));
            if (chosen == null)
            {
                chosen = a;
                try { luid = (long)a.GetUInt64(MFT_ENUM_ADAPTER_LUID); } catch { luid = 0; }
                try { EncoderName = a.GetAllocatedString(MFT_FRIENDLY_NAME); } catch { EncoderName = "H.264 HW"; }
            }
            else a.Dispose();
        }
        Marshal.FreeCoTaskMem(arr);
        return (chosen!, luid);
    }

    void CreateDevice(long luid)
    {
        using var factory = DXGI.CreateDXGIFactory1<IDXGIFactory1>();
        IDXGIAdapter1? adapter = null;
        for (uint i = 0; factory.EnumAdapters1(i, out var a).Success; i++)
        {
            var d = a.Description1;
            long l = ((long)d.Luid.HighPart << 32) | d.Luid.LowPart;
            if (luid == 0 || l == luid) { adapter = a; break; }
            a.Dispose();
        }
        var levels = new[] { FeatureLevel.Level_11_1, FeatureLevel.Level_11_0 };
        D3D11.D3D11CreateDevice(adapter, adapter == null ? DriverType.Hardware : DriverType.Unknown,
            DeviceCreationFlags.BgraSupport | DeviceCreationFlags.VideoSupport,
            levels, out device!, out context!).CheckError();
        adapter?.Dispose();
        using (var mt = device.QueryInterface<ID3D11Multithread>()) mt.SetMultithreadProtected(true);
        videoDevice = device.QueryInterface<ID3D11VideoDevice>();
        videoContext = context.QueryInterface<ID3D11VideoContext>();

        using var dxgiDevice = device.QueryInterface<IDXGIDevice>();
        // Com um jogo pesado aberto a placa atende o jogo e a conversão/cópia da captura fica na fila
        // (o encoder chegava a esperar 30 ms por quadro). Pede prioridade máxima para os comandos
        // deste dispositivo (o trabalho dele é mínimo: uma cópia e uma conversão por quadro) e não
        // deixa a placa enfileirar quadros dele. Sem permissão o Windows só recusa: segue normal.
        try
        {
            var hr = dxgiDevice.SetGPUThreadPriority(7);
            if (hr.Failure) hr = dxgiDevice.SetGPUThreadPriority(5);
            Log($"prioridade de GPU da captura: {(hr.Success ? "alta" : $"normal (0x{hr.Code:X8})")}");
        }
        catch (Exception ex) { Log("prioridade de GPU da captura: " + ex.Message); }
        try { using var d1 = device.QueryInterfaceOrNull<IDXGIDevice1>(); d1?.SetMaximumFrameLatency(1); } catch { }
        CreateDirect3D11DeviceFromDXGIDevice(dxgiDevice.NativePointer, out IntPtr inspectable).CheckHr("CreateDirect3D11DeviceFromDXGIDevice");
        winrtDevice = MarshalInterface<IDirect3DDevice>.FromAbi(inspectable);
        Marshal.Release(inspectable);
    }

    // ================================================================ captura
    void StartCapture(VideoTarget target)
    {
        IntPtr hwnd = target.Type == "window" ? new IntPtr(target.Hwnd) : IntPtr.Zero;
        IntPtr hmon = TargetMonitor(target);

        // teste: em vez de capturar, gera uma imagem com movimento (o que está na tela de quem roda o
        // teste não muda o resultado). TELA_TEST_PATTERN = blocos novos por quadro (mais = mais pesado)
        if (testPatternBlocks > 0) { StartPattern(); Log("captura: padrão de teste"); return; }

        // Monitor em HDR: captura em ponto flutuante (scRGB) e converte para SDR na placa.
        // Capturar HDR direto em 8 bits deixava as cores lavadas/estouradas para quem assiste.
        hdr = false;
        try
        {
            // (teste: TELA_TEST_HDR=1 usa o caminho do HDR num monitor comum; as cores têm de sair iguais)
            bool testHdr = Environment.GetEnvironmentVariable("TELA_TEST_HDR") == "1";
            if ((HdrInfo.IsHdr(hmon, out var monName) || testHdr) && Environment.GetEnvironmentVariable("TELA_NO_HDR") != "1")
            {
                float white = testHdr ? 1f : HdrInfo.SdrWhiteScale(monName);
                toneMapper = new HdrToneMapper(device, context, white);
                hdr = true;
                Say(new { type = "video-hdr", sdrWhiteNits = Math.Round(white * 80) });
            }
        }
        catch (Exception ex)
        {
            toneMapper?.Dispose(); toneMapper = null; hdr = false;
            Say(new { type = "warn", message = $"HDR detectado mas a conversão falhou ({ex.Message}); capturando em 8 bits." });
        }

        // Windows 10: o WGC desenha uma borda amarela ao redor do que é transmitido e não há como
        // tirar (IsBorderRequired só existe no Windows 11). A duplicação de área de trabalho (DXGI)
        // não desenha nada. TELA_CAPTURE=wgc ou =dxgi força um dos dois.
        string forced = Environment.GetEnvironmentVariable("TELA_CAPTURE") ?? "";
        useDd = forced == "dxgi" || (forced != "wgc" && !BorderRemovable);
        if (useDd)
        {
            try
            {
                StartDuplication(hmon, hwnd);
                Log("captura: DXGI Desktop Duplication (sem borda)");
                return;
            }
            catch (Exception ex)
            {
                ReleaseDd();
                useDd = false;
                Say(new { type = "warn", message = $"Captura sem borda (DXGI) falhou ({ex.Message}); usando a captura do Windows." });
            }
        }
        StartWgc(hwnd, hmon);
        Log("captura: Windows Graphics Capture");
    }

    // ---------------------------------------------------------------- refazer só a captura
    /// Jogo em tela cheia e a captura do Windows parou de entregar imagens: refaz SÓ a captura, com o encoder ligado
    /// (desligar e religar o encoder era o que travava a placa no PC do Doge, 2026-11-22). Enquanto isso o encoder
    /// segue com a última imagem. mode "same": o mesmo método de novo; "other": troca WGC <-> duplicação da área de
    /// trabalho (se o outro não abrir, volta ao de antes). Devolve o método que ficou ("wgc", "dxgi" ou "pattern").
    public string Recapture(string mode)
    {
        var target = tgt ?? throw new Exception("a captura não está ligada");
        if (!running) throw new Exception("a captura não está ligada");
        IntPtr hwnd = target.Type == "window" ? new IntPtr(target.Hwnd) : IntPtr.Zero;
        IntPtr hmon = TargetMonitor(target);
        if (hwnd != IntPtr.Zero && !IsWindow(hwnd)) throw new Exception("a janela escolhida não existe mais");
        Interlocked.Increment(ref recaptures);
        if (testPatternBlocks > 0)
        {
            ReleaseDd(); // (para o padrão de teste também)
            StartPattern();
            forceKey = true;
            return "pattern";
        }
        bool wasDd = useDd;
        StopCaptureOnly();
        bool wantDd = mode == "other" ? !wasDd : wasDd;
        Exception? first = null;
        foreach (bool dd in new[] { wantDd, !wantDd })
        {
            try
            {
                if (dd) StartDuplication(hmon, hwnd); else StartWgc(hwnd, hmon);
                useDd = dd;
                forceKey = true;
                Log($"captura refeita ({mode}): {CaptureMode}");
                return CaptureMode;
            }
            catch (Exception ex)
            {
                first ??= ex;
                Log($"refazer a captura por {(dd ? "dxgi" : "wgc")}: {ex.Message}");
                if (dd) ReleaseDd(); else StopWgcOnly();
            }
        }
        throw new Exception($"não deu para refazer a captura ({first?.Message})");
    }
    int recaptures;

    /// Para a captura (WGC ou duplicação) sem mexer no encoder nem nas texturas: a última imagem continua valendo.
    void StopCaptureOnly()
    {
        if (useDd) ReleaseDd(); else StopWgcOnly();
    }

    void StopWgcOnly() => CloseWgc();

    void CloseWgc()
    {
        try { if (framePool != null) framePool.FrameArrived -= OnFrameArrived; } catch { }
        try { if (closedItem != null) closedItem.Closed -= OnItemClosed; } catch { }
        try { session?.Dispose(); } catch { }
        try { framePool?.Dispose(); } catch { }
        // solta já as referências do .NET, senão a memória da placa espera o recolhimento de lixo. (Mesmo assim o Windows fica com
        // UMA textura do tamanho da tela a cada captura de janela, até o auxiliar fechar: medido em 2026-12-26 também num programa
        // mínimo, que só abre e fecha a captura. Não depende da fila, do dispositivo nem das imagens lidas.)
        DropRef(session); DropRef(framePool); DropRef(closedItem); DropRef(item);
        closedItem = null; session = null!; framePool = null!; item = null!;
    }

    /// Solta a referência que o .NET segura a um objeto do Windows (WinRT) sem esperar o recolhimento de lixo.
    static void DropRef(object? o) { try { (o as IWinRTObject)?.NativeObject.Dispose(); } catch { } }

    // ---------------------------------------------------------------- padrão de teste
    static readonly int testPatternBlocks = int.TryParse(Environment.GetEnvironmentVariable("TELA_TEST_PATTERN"), out var tp) ? tp : 0;
    Thread? patThread;
    volatile bool patRunning;
    ID3D11Texture2D? patTex;

    /// 1920x1080 de blocos coloridos descendo 6 pixels por quadro (movimento que o encoder prevê em
    /// parte) com alguns blocos trocados a cada quadro (detalhe novo): parecido com um jogo em movimento.
    void StartPattern()
    {
        const int W = 1920, H = 1080, B = 24;
        poolSize = new Windows.Graphics.SizeInt32 { Width = W, Height = H };
        patTex = device.CreateTexture2D(new Texture2DDescription
        {
            Width = W, Height = H, MipLevels = 1, ArraySize = 1, Format = Format.B8G8R8A8_UNorm,
            SampleDescription = new SampleDescription(1, 0), Usage = ResourceUsage.Default, BindFlags = BindFlags.RenderTarget | BindFlags.ShaderResource, // (como as do WGC)
        });
        int pitch = W * 4, rows = H * 2;
        var buf = new byte[pitch * rows];
        var rnd = new Random(7);
        void Block(int bx, int by)
        {
            byte b = (byte)rnd.Next(256), g = (byte)rnd.Next(256), r = (byte)rnd.Next(256);
            for (int y = by * B; y < Math.Min(rows, (by + 1) * B); y++)
                for (int x = bx * B; x < Math.Min(W, (bx + 1) * B); x++)
                {
                    int o = y * pitch + x * 4;
                    buf[o] = b; buf[o + 1] = g; buf[o + 2] = r; buf[o + 3] = 255;
                }
        }
        int bw = W / B, bh = rows / B;
        for (int by = 0; by < bh; by++) for (int bx = 0; bx < bw; bx++) Block(bx, by);
        patRunning = true;
        patThread = new Thread(() =>
        {
            var handle = GCHandle.Alloc(buf, GCHandleType.Pinned);
            try
            {
                // TELA_TEST_PATFPS: imagens novas por segundo (menos que o fps da transmissão = quadros repetidos)
                int patFps = int.TryParse(Environment.GetEnvironmentVariable("TELA_TEST_PATFPS"), out var pf) && pf > 0 ? pf : fps;
                long period = Stopwatch.Frequency / patFps, next = clock.ElapsedTicks;
                int off = 0;
                while (patRunning)
                {
                    next += period;
                    while (patRunning && clock.ElapsedTicks < next) Thread.Sleep(1);
                    off = (off + 6) % H;
                    for (int k = 0; k < testPatternBlocks; k++) Block(rnd.Next(bw), rnd.Next(bh));
                    lock (gpuLock)
                    {
                        if (device == null || patTex == null) break;
                        context.UpdateSubresource(patTex, 0, null, handle.AddrOfPinnedObject() + off * pitch, (uint)pitch, 0);
                        OnCapturedTexture(patTex, W, H);
                    }
                }
            }
            catch (Exception ex) { Log("padrão de teste: " + ex.Message); }
            finally { handle.Free(); }
        }) { IsBackground = true, Name = "pattern" };
        patThread.Start();
    }

    // ---------------------------------------------------------------- WGC
    void StartWgc(IntPtr hwnd, IntPtr hmon)
    {
        Log("request access");
        try { GraphicsCaptureAccess.RequestAccessAsync(GraphicsCaptureAccessKind.Borderless).AsTask().Wait(1500); } catch { }

        if (hwnd != IntPtr.Zero)
        {
            try
            {
                item = CreateItem(window: hwnd, monitor: IntPtr.Zero);
            }
            catch (Exception ex)
            {
                // janela que já fechou: erro (nada de trocar pelo monitor inteiro sem a pessoa pedir)
                if (!IsWindow(hwnd)) throw new Exception("a janela escolhida não existe mais");
                // Algumas janelas (jogos em tela cheia exclusiva, anticheat) não deixam capturar. Se a
                // janela ocupa o monitor inteiro, captura o monitor (é a mesma imagem) e AVISA na tela
                // (antes o aviso ia só para o registro). Se não ocupa, NÃO troca pelo monitor: iria ao
                // ar tudo o que está em volta dela. O app tenta então a captura do Chromium, só da janela.
                if (!CoversMonitor(hwnd, hmon)) throw new Exception($"o Windows não deixou capturar esta janela ({ex.Message})");
                item = CreateItem(window: IntPtr.Zero, monitor: hmon);
                Say(new { type = "video-warn", message = "Não deu para capturar só a janela (tela cheia exclusiva?): transmitindo o monitor inteiro em que ela está." });
            }
        }
        else
        {
            item = CreateItem(window: IntPtr.Zero, monitor: hmon);
        }
        Log("item ok");
        poolSize = item.Size;

        poolFormat = hdr ? DirectXPixelFormat.R16G16B16A16Float : DirectXPixelFormat.B8G8R8A8UIntNormalized;
        framePool = Direct3D11CaptureFramePool.CreateFreeThreaded(winrtDevice, poolFormat, PoolBuffers, poolSize);
        framePool.FrameArrived += OnFrameArrived;
        session = framePool.CreateCaptureSession(item);
        try { session.IsBorderRequired = false; } catch { }
        try { session.IsCursorCaptureEnabled = true; } catch { }
        // Monitor de 144/240 Hz com um jogo acima de 100 fps: o Windows entregava (e a placa copiava)
        // cada um desses quadros, e só 60 por segundo são usados. No Windows 11 24H2+ dá para pedir um
        // intervalo mínimo entre capturas: um pouco mais que metade do intervalo da transmissão (nunca
        // chega a faltar quadro novo na hora de codificar).
        try
        {
            long ticks = (long)(10_000_000.0 / fps * 0.55);
            if (TrySetMinUpdateInterval(session, ticks)) Log($"captura: no máximo um quadro a cada {ticks / 10000.0:0.0} ms");
        }
        catch { }
        closedItem = item;
        item.Closed += OnItemClosed;
        session.StartCapture();
    }

    // ---------------------------------------------------------------- DXGI Desktop Duplication
    void StartDuplication(IntPtr hmon, IntPtr hwnd)
    {
        ddMonitor = hmon;
        ddHwnd = hwnd;
        windowGone = false;
        CreateDuplication();
        if (hwnd != IntPtr.Zero)
        {
            // a saída fica do tamanho da janela (como no WGC); o recorte segue a janela a cada quadro
            ddWinRect = WindowRect(hwnd);
            poolSize = new Windows.Graphics.SizeInt32
            {
                Width = Math.Max(64, ddWinRect.Right - ddWinRect.Left),
                Height = Math.Max(64, ddWinRect.Bottom - ddWinRect.Top),
            };
        }
        else
        {
            poolSize = new Windows.Graphics.SizeInt32 { Width = ddDesktop.Right - ddDesktop.Left, Height = ddDesktop.Bottom - ddDesktop.Top };
        }
        cursor = new CursorOverlay(device, context);
        ddRunning = true;
        ddThread = new Thread(DdLoop) { IsBackground = true, Priority = ThreadPriority.AboveNormal, Name = "dd-capture" };
        ddThread.Start();
    }

    /// Abre (ou reabre) a duplicação do monitor na placa de vídeo do encoder.
    void CreateDuplication()
    {
        dup?.Dispose(); dup = null;
        using var dxgiDevice = device.QueryInterface<IDXGIDevice>();
        using var adapter = dxgiDevice.GetAdapter();
        for (uint i = 0; adapter.EnumOutputs(i, out IDXGIOutput? output).Success; i++)
        {
            using (output)
            {
                var d = output!.Description;
                if (d.Monitor != ddMonitor) continue;
                ddDesktop = d.DesktopCoordinates;
                // DuplicateOutput1 (Windows 10 1703+) deixa pedir ponto flutuante quando o monitor está em HDR. Só no HDR:
                // no PC do Doge (2026-11-26, RDR2 na frente) ela derrubou o auxiliar com acesso inválido dentro do
                // Windows (e o try/catch não segura isso); sem HDR a antiga entrega o mesmo BGRA de 8 bits.
                using var o5 = hdr ? output.QueryInterfaceOrNull<IDXGIOutput5>() : null;
                if (o5 != null)
                {
                    var formats = new[] { Format.R16G16B16A16_Float, Format.B8G8R8A8_UNorm };
                    try { dup = o5.DuplicateOutput1(device, 0, formats); } catch { dup = null; }
                }
                if (dup == null)
                {
                    using var o1 = output.QueryInterface<IDXGIOutput1>();
                    dup = o1.DuplicateOutput(device);
                }
                return;
            }
        }
        throw new Exception("o monitor não está ligado na placa de vídeo do encoder");
    }

    void DdLoop()
    {
        int lost = 0;
        timeBeginPeriod(1); // Thread.Sleep(1) de verdade (senão são ~15 ms)
        try { DdLoopInner(ref lost); }
        finally { timeEndPeriod(1); }
    }

    void DdLoopInner(ref int lost)
    {
        // no máximo uma cópia da tela a cada ~metade do intervalo da transmissão (como no WGC): num
        // monitor de 144 Hz, ou só mexendo o mouse, a duplicação entregava 100+ telas por segundo e
        // cada uma era copiada inteira. Sem buscar, o Windows só acumula as mudanças: nada se perde.
        long minTicks = (long)(Stopwatch.Frequency / (double)fps * 0.55);
        long lastAcquire = 0;
        while (ddRunning)
        {
            if (lastAcquire != 0 && clock.ElapsedTicks - lastAcquire < minTicks) { Thread.Sleep(1); continue; }
            var d = dup;
            if (d == null)
            {
                // refazer a duplicação falhou (tela de bloqueio, UAC, troca de modo de vídeo...):
                // tenta de novo a cada ~1 s até voltar. Antes ficava parado aqui para sempre.
                Thread.Sleep(1000);
                try { lock (gpuLock) { if (ddRunning && device != null && dup == null) CreateDuplication(); } }
                catch (Exception ex) { Log("refazer a duplicação: " + ex.Message); }
                continue;
            }
            // timeout 0: esperar dentro do AcquireNextFrame segura a trava do device D3D11 e deixa o
            // encoder e o VideoProcessor parados (a transmissão caía para ~12 fps). Perguntar a cada
            // ~1 ms custa quase nada e o quadro chega com até 1-2 ms de atraso.
            var res = d.AcquireNextFrame(0, out OutduplFrameInfo info, out IDXGIResource? resource);
            if (res.Code == DXGI_ERROR_WAIT_TIMEOUT) { Thread.Sleep(1); continue; }
            if (res.Failure)
            {
                // modo de vídeo mudou, jogo em tela cheia exclusiva, tela de bloqueio...: refaz a duplicação
                if (res.Code == DXGI_ERROR_ACCESS_LOST && lost++ < 100)
                {
                    Thread.Sleep(100);
                    try { lock (gpuLock) { if (ddRunning && device != null) CreateDuplication(); } }
                    catch (Exception ex) { Log("refazer a duplicação: " + ex.Message); }
                    continue;
                }
                if (ddRunning) Fail($"captura DXGI parou (0x{res.Code:X8})");
                return;
            }
            lost = 0;
            lastAcquire = clock.ElapsedTicks;
            try
            {
                using var tex = resource!.QueryInterface<ID3D11Texture2D>();
                lock (gpuLock)
                {
                    if (device == null || !ddRunning) return; // (parou enquanto esta imagem esperava a vez: sem o recorte da janela, não usa)
                    if (info.LastMouseUpdateTime != 0 && cursor != null) cursor.Update(d, info);
                    // Janela minimizada: fica na última imagem dela. A duplicação é do monitor inteiro e
                    // o recorte continuaria no lugar onde a janela estava, mostrando ao vivo o que está
                    // ATRÁS dela (área de trabalho, outras janelas). Idem por um instante depois de
                    // restaurar: a animação de abrir ainda deixa o fundo à mostra.
                    if (ddHwnd != IntPtr.Zero && IsIconic(ddHwnd)) ddHoldUntil = clock.ElapsedTicks + Stopwatch.Frequency * 4 / 10;
                    if (ddHwnd == IntPtr.Zero || clock.ElapsedTicks >= ddHoldUntil)
                    {
                        var desc = tex.Description;
                        OnCapturedTexture(tex, (int)desc.Width, (int)desc.Height);
                    }
                }
            }
            catch (Exception ex) { Log("quadro DXGI: " + ex.Message); }
            finally
            {
                resource?.Dispose();
                try { d.ReleaseFrame(); } catch { }
            }
        }
    }

    void ReleaseDd()
    {
        patRunning = false;
        var pt = patThread;
        if (pt != null && pt != Thread.CurrentThread) pt.Join(1500);
        patThread = null;
        lock (gpuLock) { try { patTex?.Dispose(); } catch { } patTex = null; }
        ddRunning = false;
        var t = ddThread;
        if (t != null && t != Thread.CurrentThread) t.Join(2000);
        ddThread = null;
        try { dup?.Dispose(); } catch { }
        dup = null;
        lock (gpuLock)
        {
            try { cursor?.Dispose(); } catch { }
            cursor = null;
            // Transmitindo só uma JANELA: a cópia guardada é do monitor inteiro e o recorte depende do ddHwnd. Sem isto, enquanto
            // a captura era refeita os quadros saíam sem o recorte: o monitor todo aparecia para os amigos por um instante.
            // Assim o envio segue com a última imagem já recortada até a captura nova chegar.
            if (ddHwnd != IntPtr.Zero) latestKept = false;
            ddHwnd = IntPtr.Zero;
        }
    }

    long ddHoldUntil; // (clock.ElapsedTicks) até quando a imagem da janela fica parada (minimizada/abrindo)

    /// A janela ocupa o monitor inteiro? (aí capturar o monitor mostra a mesma imagem)
    static bool CoversMonitor(IntPtr hwnd, IntPtr hmon)
    {
        var mi = new MONITORINFO { cbSize = Marshal.SizeOf<MONITORINFO>() };
        if (!GetWindowRect(hwnd, out RECT r) || !GetMonitorInfo(hmon, ref mi)) return false;
        var m = mi.rcMonitor;
        return r.Left <= m.Left && r.Top <= m.Top && r.Right >= m.Right && r.Bottom >= m.Bottom;
    }

    /// Retângulo da janela em pixels da tela (bordas visíveis, sem a sombra). Minimizada: o último válido.
    RECT WindowRect(IntPtr hwnd)
    {
        if (IsIconic(hwnd)) return ddWinRect;
        RECT r;
        if (DwmGetWindowAttribute(hwnd, 9 /*DWMWA_EXTENDED_FRAME_BOUNDS*/, out r, Marshal.SizeOf<RECT>()) != 0 || r.Right - r.Left < 2 || r.Bottom - r.Top < 2)
            if (!GetWindowRect(hwnd, out r)) return ddWinRect;
        if (r.Right - r.Left < 2 || r.Bottom - r.Top < 2) return ddWinRect;
        ddWinRect = r;
        return r;
    }

    GraphicsCaptureItem? closedItem;
    void OnItemClosed(GraphicsCaptureItem sender, object _)
    {
        if (running && ReferenceEquals(sender, closedItem)) Say(new { type = "video-ended" });
    }

    void OnFrameArrived(Direct3D11CaptureFramePool pool, object _)
    {
        if (closing) return;
        using var frame = pool.TryGetNextFrame();
        if (frame == null) return;
        var cs = frame.ContentSize;
        var surf = frame.Surface;
        IntPtr surface = MarshalInterface<IDirect3DSurface>.FromManaged(surf);
        try
        {
            IntPtr texPtr = GetDxgiInterface(surface, typeof(ID3D11Texture2D).GUID);
            using var tex = new ID3D11Texture2D(texPtr);
            lock (gpuLock) OnCapturedTexture(tex, cs.Width, cs.Height);
        }
        finally
        {
            Marshal.Release(surface);
            // solta já a referência do .NET à textura (sem isto ela esperava o recolhimento de lixo, com a textura presa)
            DropRef(surf);
        }

        // janela mudou de tamanho: recria o pool (a saída continua do mesmo tamanho, com bordas)
        if (cs.Width != poolSize.Width || cs.Height != poolSize.Height)
        {
            poolSize = cs;
            pool.Recreate(winrtDevice, poolFormat, PoolBuffers, cs);
            Program.CollectSoon(); // as cópias do tamanho antigo só voltam para a placa quando o .NET recolhe os objetos delas
        }
    }

    /// Chegou uma imagem (WGC ou DXGI): converte para o tamanho da transmissão, ou guarda inteira (ver `latest`). Chamar com gpuLock.
    void OnCapturedTexture(ID3D11Texture2D tex, int cw, int ch)
    {
        if (device == null || nv12[0] == null) return; // já foi encerrado (ou ainda iniciando)
        var desc = tex.Description;
        bool keep = ddRunning || keepFrames;
        if (toneMapper != null && desc.Format != Format.R16G16B16A16_Float)
        {
            // a captura veio em 8 bits (duplicação sem ponto flutuante): não há o que converter
            toneMapper.Dispose(); toneMapper = null; hdr = false;
        }
        if (latestW != (int)desc.Width || latestH != (int)desc.Height || latestFormat != desc.Format || latestKept != keep)
        {
            vpIn?.Dispose(); vpIn = null;
            latest?.Dispose(); latest = null;
            latestW = 0;
            if (keep)
            {
                latest = device.CreateTexture2D(new Texture2DDescription
                {
                    Width = desc.Width, Height = desc.Height, MipLevels = 1, ArraySize = 1,
                    Format = desc.Format, SampleDescription = new SampleDescription(1, 0), // BGRA 8 bits ou FP16 (HDR)
                    Usage = ResourceUsage.Default, BindFlags = BindFlags.RenderTarget | BindFlags.ShaderResource,
                });
            }
            latestW = (int)desc.Width;
            latestH = (int)desc.Height;
            latestFormat = desc.Format;
            latestKept = keep;
            cursor?.ResetTarget();
            if (toneMapper != null)
            {
                toneMapper.ResetSource();
                if (keep) toneMapper.Process(latest!, latestW, latestH); // cria a textura SDR do novo tamanho
                toneMappedAt = -1;
            }
            vpPending = true;
        }
        // Conversão (VideoProcessor) para o tamanho novo. Se falhava, ficava sem conversão PARA SEMPRE: a captura seguia
        // chegando e o encoder não recebia nada (o Tarrasque, 2026-11-22: 44 quadros capturados e 0 codificados por
        // segundo, a tela dele parada para todo mundo e sem aviso nenhum). Agora tenta de novo a cada meio segundo,
        // avisa, e depois de 5 s desiste com erro (o app reinicia a captura).
        if (vpPending && clock.ElapsedTicks >= vpRetryAt)
        {
            try
            {
                if (testVpFail > 0) { testVpFail--; throw new Exception("falha simulada (teste)"); }
                CreateProcessor();
                vpPending = false;
                if (vpFailSince != 0) Log("conversão da imagem voltou");
                vpFailSince = 0;
            }
            catch (Exception ex)
            {
                vpRetryAt = clock.ElapsedTicks + Stopwatch.Frequency / 2;
                if (vpFailSince == 0)
                {
                    vpFailSince = clock.ElapsedTicks;
                    Say(new { type = "warn", message = $"A conversão da imagem falhou ({latestW}x{latestH} {desc.Format}): {ex.Message}. Tentando de novo." });
                }
                else if (clock.ElapsedTicks - vpFailSince > Stopwatch.Frequency * 5) Fail($"a conversão da imagem falhou ({latestW}x{latestH}: {ex.Message})");
            }
        }
        contentW = Math.Min(cw, latestW);
        contentH = Math.Min(ch, latestH);
        if (keep)
        {
            context.CopyResource(latest!, tex);
            // DXGI em 8 bits: o mouse entra aqui (a cada quadro novo ou movimento do mouse a duplicação
            // entrega a tela inteira, então nunca sobra rastro). No HDR ele entra depois da conversão.
            if (toneMapper == null) cursor?.Draw(latest!, latestW, latestH);
        }
        else if (!vpPending && !ConvertNow(tex))
        {
            if (keepFrames) OnCapturedTexture(tex, cw, ch); // esta mesma imagem, agora guardando a cópia
            return;
        }
        long tNow = Stopwatch.GetTimestamp(), gap = tNow - Volatile.Read(ref lastCaptureAt);
        captureGap = gap > Stopwatch.Frequency / 10 ? gap : captureGap + (gap - captureGap) / 8; // (média; parou por 0,1 s: recomeça)
        Volatile.Write(ref lastCaptureAt, tNow);
        capturedFrames++;
        statCaptured++;
    }
    long lastCaptureAt;     // Stopwatch.GetTimestamp() da última imagem capturada
    long captureGap = long.MaxValue / 4; // intervalo médio entre as capturas

    /// Converte a imagem que acabou de chegar, direto da textura do Windows. Se a placa não aceitar, passa a guardar a cópia
    /// inteira e converter depois (como era até a 1.0.78).
    bool ConvertNow(ID3D11Texture2D tex)
    {
        try
        {
            if (testDirectFail) throw new Exception("falha simulada (teste)");
            var from = tex;
            if (toneMapper != null)
            {
                toneMapper.Process(tex, latestW, latestH); // HDR -> SDR
                toneMapper.ResetSource();                  // (não segura a textura do Windows)
                from = toneMapper.Output!;
            }
            using (var view = CreateInView(from)) ConvertImage(view);
            context.Flush(); // já: a textura volta para o Windows logo em seguida
            return true;
        }
        catch (Exception ex)
        {
            if (device.DeviceRemovedReason.Failure) return false; // a placa reiniciou: quem avisa é o TickLoop
            keepFrames = true;
            Log($"conversão direta da captura recusada ({ex.Message}): guardando a cópia inteira");
            return false;
        }
    }
    static readonly bool testDirectFail = Environment.GetEnvironmentVariable("TELA_TEST_DIRECTFAIL") == "1";

    /// `view` (a captura) -> `image`, com o recorte e as faixas pretas.
    void ConvertImage(ID3D11VideoProcessorInputView view)
    {
        SetRects();
        Blt(view, imageOut!);
        imageReady = true;
    }

    void Blt(ID3D11VideoProcessorInputView from, ID3D11VideoProcessorOutputView to)
    {
        var stream = new VideoProcessorStream { Enable = true, InputSurface = from };
        videoContext.VideoProcessorBlt(vp!, to, 0, 1, new[] { stream }).CheckError();
    }

    // ================================================================ conversão (VideoProcessor)
    bool vpPending;       // a conversão precisa ser (re)criada para o tamanho atual da captura
    long vpRetryAt;       // (clock.ElapsedTicks) próxima tentativa depois de uma falha
    long vpFailSince;     // (clock.ElapsedTicks) desde quando está falhando; 0 = ok
    // teste: TELA_TEST_VPFAIL=n faz as n primeiras criações da conversão falharem (n grande = nunca volta)
    static int testVpFail = int.TryParse(Environment.GetEnvironmentVariable("TELA_TEST_VPFAIL"), out var vf) ? vf : 0;

    void CreateOutputTextures()
    {
        if (!light) image = CreateNv12(); // antes das outras: a captura já começou e espera por nv12[0]
        for (int i = ringN - 1; i >= 0; i--) nv12[i] = CreateNv12();
    }

    ID3D11Texture2D CreateNv12() => device.CreateTexture2D(new Texture2DDescription
    {
        Width = (uint)Width, Height = (uint)Height, MipLevels = 1, ArraySize = 1,
        Format = Format.NV12, SampleDescription = new SampleDescription(1, 0),
        Usage = ResourceUsage.Default, BindFlags = BindFlags.RenderTarget,
    });

    ID3D11VideoProcessorInputView CreateInView(ID3D11Texture2D tex)
    {
        videoDevice.CreateVideoProcessorInputView(tex, vpEnum!,
            new VideoProcessorInputViewDescription { FourCC = 0, ViewDimension = VideoProcessorInputViewDimension.Texture2D, Texture2D = new Texture2DVideoProcessorInputView { MipSlice = 0 } },
            out var view).CheckError();
        return view!;
    }

    ID3D11VideoProcessorOutputView CreateOutView(ID3D11Texture2D tex)
    {
        videoDevice.CreateVideoProcessorOutputView(tex, vpEnum!,
            new VideoProcessorOutputViewDescription { ViewDimension = VideoProcessorOutputViewDimension.Texture2D, Texture2D = new Texture2DVideoProcessorOutputView { MipSlice = 0 } },
            out var view).CheckError();
        return view!;
    }

    /// O encoder aceita outro quadro, mas todas as texturas estão com ele: cria mais uma. Ela entra na posição da vez, e
    /// as que estão em uso continuam na mesma ordem (a mais antiga é a próxima). Só a thread do ritmo chama.
    bool GrowRing()
    {
        lock (gpuLock)
        {
            if (device == null || ringN >= ringMax) return false;
            ID3D11Texture2D? tex = null;
            try
            {
                tex = CreateNv12();
                // (só a versão leve converte direto para elas; sem conversão agora, o CreateProcessor cria todas)
                var view = light && vpEnum != null ? CreateOutView(tex) : null!;
                for (int i = ringN; i > ringIndex; i--) { nv12[i] = nv12[i - 1]; vpOut[i] = vpOut[i - 1]; }
                nv12[ringIndex] = tex; vpOut[ringIndex] = view;
                ringN++;
                Log($"encoder atrasado: {ringN} texturas de entrada");
                return true;
            }
            catch (Exception ex)
            {
                tex?.Dispose();
                ringMax = ringN;
                Log($"a placa não deu mais uma textura ({ex.Message}): segue com {ringN}");
                return false;
            }
        }
    }

    /// Principal: captura -> `image`. Leve: a `image` da principal -> as texturas do encoder dela.
    void CreateProcessor()
    {
        vpIn?.Dispose(); imageOut?.Dispose(); vp?.Dispose(); vpEnum?.Dispose();
        vpIn = null; imageOut = null; vp = null; vpEnum = null;
        for (int i = 0; i < vpOut.Length; i++) { vpOut[i]?.Dispose(); vpOut[i] = null!; }
        var content = new VideoProcessorContentDescription
        {
            InputFrameFormat = VideoFrameFormat.Progressive,
            InputWidth = (uint)(main?.Width ?? latestW), InputHeight = (uint)(main?.Height ?? latestH),
            OutputWidth = (uint)Width, OutputHeight = (uint)Height,
            InputFrameRate = new Rational((uint)fps, 1), OutputFrameRate = new Rational((uint)fps, 1),
            Usage = VideoUsage.PlaybackNormal,
        };
        videoDevice.CreateVideoProcessorEnumerator(content, out vpEnum).CheckError();
        videoDevice.CreateVideoProcessor(vpEnum, 0, out vp).CheckError();
        if (main != null)
        {
            for (int i = 0; i < ringN; i++) vpOut[i] = CreateOutView(nv12[i]);
            vpIn = CreateInView(main.image!);
        }
        else
        {
            imageOut = CreateOutView(image!);
            // no HDR, o VideoProcessor lê a versão já convertida para SDR
            if (latestKept) vpIn = CreateInView(toneMapper?.Output ?? latest!);
        }

        // cores: RGB cheio -> YUV BT.709 faixa limitada (o que o decodificador espera). Na leve a imagem já está assim.
        try
        {
            using var vc1 = videoContext.QueryInterface<ID3D11VideoContext1>();
            vc1.VideoProcessorSetStreamColorSpace1(vp, 0, light ? ColorSpaceType.YcbcrStudioG22LeftP709 : ColorSpaceType.RgbFullG22NoneP709);
            vc1.VideoProcessorSetOutputColorSpace1(vp, ColorSpaceType.YcbcrStudioG22LeftP709);
        }
        catch { }
        videoContext.VideoProcessorSetStreamAutoProcessingMode(vp, 0, false);
        videoContext.VideoProcessorSetStreamFrameFormat(vp, 0, VideoFrameFormat.Progressive);
    }

    /// Versão leve: prepara a conversão na primeira vez. Falhou: tenta de novo a cada meio segundo e desiste depois de 5 s
    /// (como a principal). Chamar com gpuLock.
    bool LightReady()
    {
        var m = main!;
        if (m.image == null || !m.imageReady || m.vpPending) return false; // a principal ainda não tem imagem pronta (ou já foi desligada)
        if (vpIn != null) return true;
        if (clock.ElapsedTicks < vpRetryAt) return false;
        try
        {
            CreateProcessor();
            vpFailSince = 0;
            return true;
        }
        catch (Exception ex)
        {
            vpRetryAt = clock.ElapsedTicks + Stopwatch.Frequency / 2;
            if (vpFailSince == 0) { vpFailSince = clock.ElapsedTicks; Log("conversão da versão leve: " + ex.Message); }
            else if (clock.ElapsedTicks - vpFailSince > Stopwatch.Frequency * 5) Fail($"a conversão da versão leve falhou ({ex.Message})");
            return false;
        }
    }

    /// HDR -> SDR da cópia guardada, uma vez por imagem capturada (os quadros repetidos usam o mesmo resultado).
    void ToneMap()
    {
        if (toneMapper == null || latest == null || toneMappedAt == capturedFrames) return;
        toneMapper.Process(latest, latestW, latestH);
        if (toneMapper.Output != null) cursor?.Draw(toneMapper.Output, latestW, latestH);
        toneMappedAt = capturedFrames;
    }

    // escala mantendo a proporção, com faixas pretas se precisar
    void SetRects()
    {
        int fullW = Math.Max(1, contentW), fullH = Math.Max(1, contentH);
        int sx = 0, sy = 0, cw = fullW, ch = fullH;
        if (ddHwnd != IntPtr.Zero && fullW >= 4 && fullH >= 4)
        {
            // duplicação do monitor inteiro: recorta a janela onde ela está agora
            var r = WindowRect(ddHwnd);
            var desk = ddDesktop;
            int l = Math.Clamp(r.Left - desk.Left, 0, fullW - 2);
            int tp = Math.Clamp(r.Top - desk.Top, 0, fullH - 2);
            int rr = Math.Clamp(r.Right - desk.Left, l + 2, fullW);
            int bt = Math.Clamp(r.Bottom - desk.Top, tp + 2, fullH);
            sx = l; sy = tp; cw = rr - l; ch = bt - tp;
        }
        // área escolhida (frações) -> pixels da captura (dentro da janela, se for o caso)
        var t = tgt;
        if (t != null && (t.CropW < 1 || t.CropH < 1) && cw >= 4 && ch >= 4)
        {
            int ox = sx, oy = sy, ow = cw, oh = ch;
            sx = ox + Math.Clamp((int)Math.Round(t.CropX * ow), 0, ow - 2);
            sy = oy + Math.Clamp((int)Math.Round(t.CropY * oh), 0, oh - 2);
            cw = Math.Clamp((int)Math.Round(t.CropW * ow), 2, ox + ow - sx);
            ch = Math.Clamp((int)Math.Round(t.CropH * oh), 2, oy + oh - sy);
        }
        // O vídeo só aceita tamanho par: uma janela de 1281x721 vira 1280x720. Sem isto a imagem inteira era reduzida 0,1% para
        // caber (texto borrado) e sobrava uma faixa preta de 2 pontos; assim só a última linha/coluna fica de fora.
        if ((cw & ~1) == Width && (ch & ~1) == Height) { cw = Width; ch = Height; }
        double s = Math.Min((double)Width / cw, (double)Height / ch);
        int dw = Math.Max(2, Math.Min(Width, (int)Math.Round(cw * s)) & ~1), dh = Math.Max(2, Math.Min(Height, (int)Math.Round(ch * s)) & ~1);
        int dx = ((Width - dw) / 2) & ~1, dy = ((Height - dh) / 2) & ~1;
        videoContext.VideoProcessorSetStreamSourceRect(vp!, 0, true, new RawRect(sx, sy, sx + cw, sy + ch));
        videoContext.VideoProcessorSetStreamDestRect(vp!, 0, true, new RawRect(dx, dy, dx + dw, dy + dh));
        videoContext.VideoProcessorSetOutputTargetRect(vp!, true, new RawRect(0, 0, Width, Height));
    }

    // ================================================================ encoder (Media Foundation, async HW MFT)
    void CreateEncoder(IMFActivate activate)
    {
        Step("criar o encoder", () =>
        {
            encoder = activate.ActivateObject<IMFTransform>(typeof(IMFTransform).GUID);
            activate.Dispose();
            using var attrs = encoder.Attributes;
            attrs.Set(TRANSFORM_ASYNC_UNLOCK, 1u);
        });

        Step("ligar o encoder à placa de vídeo", () =>
        {
            deviceManager = MediaFactory.MFCreateDXGIDeviceManager();
            deviceManager.ResetDevice(device).CheckError();
            encoder.ProcessMessage(TMessageType.MessageSetD3DManager, (UIntPtr)(ulong)deviceManager.NativePointer);
        });

        Guid iid = IID_ICodecAPI;
        if (Marshal.QueryInterface(encoder.NativePointer, ref iid, out codecApi) != 0) codecApi = IntPtr.Zero;
        // taxa constante (sem picos na rede), baixa latência, sem B-frames, keyframe a cada 30 s
        SetCodec(CODECAPI_RateControlMode, 0u);               // CBR
        SetCodec(CODECAPI_MeanBitRate, (uint)bitrateKbps * 1000);
        // VBV de ~8 quadros (133 ms a 60 fps). Com 4 quadros cada quadro tinha um orçamento rígido:
        // keyframes e cenas pesadas saíam borrados e os bits não usados se perdiam (o Discord
        // mediu o mesmo: janela maior = imagem melhor e bitrate médio mais perto do alvo)
        SetCodec(CODECAPI_BufferSize, (uint)bitrateKbps * 1000 / (uint)fps * 8);
        vbvKbps = bitrateKbps;
        SetCodecBool(CODECAPI_LowLatencyMode, true);
        SetCodec(CODECAPI_BPictureCount, 0u);
        // keyframe custa 6 a 10 quadros normais: com um a cada 4 s a imagem "respirava" (borrava) a
        // cada 4 s. Quem entra ou perde a imagem pede um na hora (PLI), então quase não precisa dos
        // automáticos (o Discord usa ~1 por minuto)
        SetCodec(CODECAPI_GOPSize, (uint)fps * 30);
        SetCodec(CODECAPI_QualityVsSpeed, 75u); // preset de mais qualidade (NVENC aguenta folgado a 1080p60)
        // Piso de qualidade (QP mínimo). Sem ele, com a imagem quase parada, a taxa constante ia
        // baixando o QP até quase "sem perdas" e gastava 1,5 a 3 Mb/s codificando ruído que ninguém
        // vê. Medido na tela de verdade (NVIDIA, 1080p60 a 12 Mb/s): o quadro típico caiu de ~2,7 KB
        // para ~0,3 KB em H.264, de ~2 KB para ~0,6 KB em H.265 e de ~0,7 KB para ~0,09 KB em AV1.
        // QP 16-18 já é visualmente sem perdas; em movimento o QP fica bem acima e nada muda. Sobra
        // upload para o jogo de quem transmite e economiza o limite mensal do servidor de vídeo.
        // (escala 0-51 nos três encoders da NVIDIA; encoder que recusar continua como antes)
        // TELA_TEST_MINQP: outro valor para medir (0 = sem piso)
        int minQp = hevc ? 18 : 16;
        if (int.TryParse(Environment.GetEnvironmentVariable("TELA_TEST_MINQP"), out var tq)) minQp = Math.Clamp(tq, 0, 51);
        MinQp = minQp > 0 && CallSetValue(CODECAPI_VideoMinQP, new VARIANT { vt = 19, ui4 = (uint)minQp }, true) >= 0 ? minQp : 0;

        // Formato de saída: tenta o completo (High + cores BT.709); se o encoder recusar,
        // tenta versões mais simples antes de desistir.
        var outErrors = new List<string>();
        // H.264: 100 High, 77 Main. H.265: 1 = Main (8 bits 4:2:0). AV1: 1 = Main 4:2:0 8 bits
        var profiles = hevc || av1
            ? new[] { (1u, true), (1u, false), (0u, true), (0u, false) }
            : new[] { (100u, true), (100u, false), (77u, false), (0u, false) };
        foreach (var (profile, colors) in profiles)
        {
            try
            {
                using var outType = MediaFactory.MFCreateMediaType();
                outType.Set(MT_MAJOR_TYPE, MediaType_Video);
                outType.Set(MT_SUBTYPE, OutSubtype);
                outType.Set(MT_AVG_BITRATE, (uint)bitrateKbps * 1000);
                outType.Set(MT_FRAME_SIZE, ((ulong)Width << 32) | (uint)Height);
                outType.Set(MT_FRAME_RATE, ((ulong)fps << 32) | 1u);
                outType.Set(MT_PIXEL_ASPECT_RATIO, (1UL << 32) | 1u);
                outType.Set(MT_INTERLACE_MODE, 2u);                       // progressivo
                if (profile != 0) outType.Set(MT_MPEG2_PROFILE, profile);
                if (colors)
                {
                    outType.Set(MT_YUV_MATRIX, 1u);                       // BT.709
                    outType.Set(MT_VIDEO_NOMINAL_RANGE, 2u);              // 16-235
                    outType.Set(MT_VIDEO_PRIMARIES, 2u);
                    outType.Set(MT_TRANSFER_FUNCTION, 5u);
                }
                encoder.SetOutputType(0, outType, 0);
                outErrors.Clear();
                break;
            }
            catch (Exception ex) { outErrors.Add($"perfil {profile}{(colors ? "+cores" : "")}: {ex.Message}"); }
        }
        if (outErrors.Count > 0)
            throw new Exception($"Falha ao definir o formato de saída {Width}x{Height}@{fps} ({string.Join("; ", outErrors)})");

        Step($"definir o formato de entrada NV12 {Width}x{Height}", () =>
        {
            using var inType = MediaFactory.MFCreateMediaType();
            inType.Set(MT_MAJOR_TYPE, MediaType_Video);
            inType.Set(MT_SUBTYPE, VideoFormat_NV12);
            inType.Set(MT_FRAME_SIZE, ((ulong)Width << 32) | (uint)Height);
            inType.Set(MT_FRAME_RATE, ((ulong)fps << 32) | 1u);
            inType.Set(MT_PIXEL_ASPECT_RATIO, (1UL << 32) | 1u);
            inType.Set(MT_INTERLACE_MODE, 2u);
            encoder.SetInputType(0, inType, 0);
        });
        ReadSequenceHeader();

        Step("iniciar o encoder", () =>
        {
            events = encoder.QueryInterface<IMFMediaEventGenerator>();
            encoder.ProcessMessage(TMessageType.MessageNotifyBeginStreaming, UIntPtr.Zero);
            encoder.ProcessMessage(TMessageType.MessageNotifyStartOfStream, UIntPtr.Zero);
        });
    }

    void ReadSequenceHeader()
    {
        try
        {
            using var t = encoder.GetOutputCurrentType(0);
            sequenceHeader = t.GetBlob(MT_MPEG_SEQUENCE_HEADER);
        }
        catch { sequenceHeader = null; }
        // AV1: o MF pode entregar no formato "av1C" (4 bytes de cabeçalho + OBUs). Só usa se o
        // que sobrar for mesmo um sequence header OBU válido; senão não injeta nada
        av1SeqObus = null;
        if (av1 && sequenceHeader != null)
        {
            var h = sequenceHeader.Length >= 4 && (sequenceHeader[0] & 0x80) != 0 ? sequenceHeader[4..] : sequenceHeader;
            if (h.Length > 0 && HasObu(h, 1)) av1SeqObus = h;
        }
    }
    byte[]? av1SeqObus;

    // tamanho total do primeiro OBU se ele for do tipo pedido (cabeçalho + extensão + leb128 + dados); senão 0
    static int ObuLength(ReadOnlySpan<byte> d, int obuType)
    {
        if (d.Length < 1 || ((d[0] >> 3) & 0xF) != obuType || (d[0] & 2) == 0) return 0;
        int p = 1 + ((d[0] & 4) != 0 ? 1 : 0);
        long size = 0; int shift = 0;
        while (p < d.Length) { byte b = d[p++]; size |= (long)(b & 0x7F) << shift; shift += 7; if ((b & 0x80) == 0 || shift > 56) break; }
        long total = p + size;
        return total <= d.Length ? (int)total : 0;
    }

    static void Log(string m) => Console.Error.WriteLine("[video] " + m);

    /// Etapa atual da placa (aparece no aviso quando a placa trava).
    public static volatile string CurrentStep = "-";

    static void Step(string what, Action action)
    {
        CurrentStep = what;
        try { action(); }
        catch (Exception ex) { throw new Exception($"Falha ao {what}: {ex.Message}", ex); }
    }

    public void SetBitrate(int kbps)
    {
        if (kbps == bitrateKbps) return;
        bitrateKbps = kbps;
        // só o bitrate médio: mudar o buffer (VBV) faz o encoder reiniciar e gerar um keyframe
        // (medido na NVIDIA: com o bitrate menor os quadros-chave já saem menores sem mexer no buffer)
        // Ele é acertado junto com o próximo quadro-chave (SubmitFrame).
        SetCodec(CODECAPI_MeanBitRate, (uint)kbps * 1000);
    }
    int vbvKbps;   // o bitrate para o qual o buffer (VBV) está ajustado
    bool nvidia;   // só foi conferido nela: nas outras placas o buffer fica como começou

    public void RequestKeyFrame() => forceKey = true;

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    struct VARIANT { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public uint ui4; [FieldOffset(8)] public short boolVal; }

    void SetCodec(Guid api, uint value)
    {
        var v = new VARIANT { vt = 19, ui4 = value }; // VT_UI4
        CallSetValue(api, v);
    }
    void SetCodecBool(Guid api, bool value)
    {
        var v = new VARIANT { vt = 11, boolVal = (short)(value ? -1 : 0) }; // VT_BOOL
        CallSetValue(api, v);
    }
    int CallSetValue(Guid api, VARIANT v, bool quiet = false)
    {
        if (codecApi == IntPtr.Zero) return unchecked((int)0x80004002);
        var vtbl = *(IntPtr**)codecApi;
        var setValue = (delegate* unmanaged[Stdcall]<IntPtr, Guid*, VARIANT*, int>)vtbl[9];
        int hr = setValue(codecApi, &api, &v);
        // (o encoder da NVIDIA recusa "0 quadros B" porque já não usa nenhum no modo de baixa latência:
        //  não é problema e o aviso só enchia o registro a cada início de transmissão)
        if (hr < 0 && !quiet && api != CODECAPI_BPictureCount) Say(new { type = "warn", message = $"Encoder não aceitou {api}: 0x{hr:X8}" });
        return hr;
    }

    void EventLoop()
    {
        try
        {
            while (running)
            {
                using var ev = events.GetEvent(0);
                var type = ev.EventType;
                if (type == MediaEventTypes.TransformNeedInput)
                {
                    // teste: encoder lento (placa disputada por um jogo), o tempo todo ou só nos primeiros segundos
                    if (testSlowEncMs > 0 && (testSlowForMs == 0 || clock.ElapsedMilliseconds < testSlowForMs)) Thread.Sleep(testSlowEncMs);
                    Interlocked.Increment(ref needInput);
                }
                else if (type == MediaEventTypes.TransformHaveOutput) DrainOutput();
                else if (type == MediaEventTypes.Error || ev.Status.Failure)
                {
                    // ex.: a placa de vídeo foi resetada (driver atualizado, jogo trocou o modo de tela)
                    Fail($"encoder parou (0x{ev.Status.Code:X8})");
                    return;
                }
            }
        }
        catch (Exception ex)
        {
            Fail("encoder: " + ex.Message);
        }
    }

    /// Para tudo e avisa o app uma única vez (ele reinicia a captura sozinho).
    int failed;
    void Fail(string message)
    {
        if (!running || Interlocked.Exchange(ref failed, 1) == 1) return;
        running = false;
        Program.SendJson(light ? new { type = "video-light-error", message } : new { type = "video-error", message });
    }

    long tickBeat;  // a última volta do ritmo fixo (Stopwatch.GetTimestamp); 0 = ainda não começou
    long lastOutAt; // a última saída do encoder
    /// Há quantos segundos o ritmo fixo não dá uma volta (0 = não está rodando). Preso dentro de uma chamada da placa, não
    /// sai nem estatística: quem percebe é o vigia do Program.
    public double TickSilentSecs
    {
        get
        {
            long b = Volatile.Read(ref tickBeat);
            return !running || b == 0 ? 0 : (Stopwatch.GetTimestamp() - b) / (double)Stopwatch.Frequency;
        }
    }
    public void FailHung() => Fail("a placa de vídeo parou de responder no meio da transmissão");

    int outputErrors;
    void DrainOutput()
    {
        var odb = new OutputDataBuffer { StreamID = 0 };
        var res = encoder.ProcessOutput(ProcessOutputFlags.None, 1, ref odb, out _);
        if (res.Code == MF_E_TRANSFORM_STREAM_CHANGE)
        {
            using var t = encoder.GetOutputAvailableType(0, 0);
            encoder.SetOutputType(0, t, 0);
            ReadSequenceHeader();
            return;
        }
        if (res.Code == MF_E_TRANSFORM_NEED_MORE_INPUT) return;
        if (res.Failure)
        {
            odb.Events?.Dispose();
            try { odb.Sample?.Dispose(); } catch { }
            if (Interlocked.Decrement(ref inFlight) < 0) Interlocked.Exchange(ref inFlight, 0);
            if (++outputErrors >= 30) { Fail($"encoder falhando (0x{res.Code:X8})"); return; }
            Say(new { type = "warn", message = $"ProcessOutput 0x{res.Code:X8}" });
            return;
        }
        outputErrors = 0;
        Volatile.Write(ref lastOutAt, Stopwatch.GetTimestamp());

        using var sample = odb.Sample;
        odb.Events?.Dispose();
        if (sample == null) return;
        bool key = false;
        try { key = sample.GetUInt32(SampleExtension_CleanPoint) != 0; } catch { }
        long time100ns = sample.SampleTime;
        Interlocked.Decrement(ref inFlight); // o encoder terminou de usar uma textura de entrada
        if (dropUntilKey)
        {
            if (!key) return;
            dropUntilKey = false;
        }

        using var buffer = sample.ConvertToContiguousBuffer();
        buffer.Lock(out IntPtr ptr, out _, out int len);
        try
        {
            var data = new ReadOnlySpan<byte>((void*)ptr, len);
            // keyframe sem os parâmetros (SPS no H.264, VPS no H.265, sequence header no AV1): coloca na frente
            byte[]? header = av1 ? av1SeqObus : sequenceHeader;
            bool needHeader = key && header != null && !(av1 ? HasObu(data, 1) : hevc ? HasHevcNal(data, 32) : HasNal(data, 7));
            int total = 1 + 8 + (needHeader ? header!.Length : 0) + len;
            byte[] packet = new byte[total];
            packet[0] = (byte)(key ? 1 : 0);
            BitConverter.TryWriteBytes(packet.AsSpan(1), time100ns / 10); // microssegundos
            int off = 9;
            if (needHeader)
            {
                // AV1: o "temporal delimiter" (se houver) tem que continuar sendo o primeiro OBU
                int td = av1 ? ObuLength(data, 2) : 0;
                data[..td].CopyTo(packet.AsSpan(off)); off += td;
                header!.CopyTo(packet, off); off += header.Length;
                data[td..].CopyTo(packet.AsSpan(off));
            }
            else data.CopyTo(packet.AsSpan(off));
            Program.Send(PacketType, packet);

            Interlocked.Increment(ref statFrames);
            Interlocked.Add(ref statBytes, total);
            if (key) Interlocked.Increment(ref statKeys);
            lock (submitTicks)
            {
                if (submitTicks.Remove(time100ns, out long t0))
                    statLatency += (clock.ElapsedTicks - t0) * 1000.0 / Stopwatch.Frequency;
            }
        }
        finally { buffer.Unlock(); }
    }

    // AV1 (formato "low overhead": cada OBU com tamanho): procura um OBU do tipo pedido
    static bool HasObu(ReadOnlySpan<byte> d, int obuType)
    {
        int i = 0;
        for (int n = 0; n < 16 && i < d.Length; n++)
        {
            byte h = d[i];
            int type = (h >> 3) & 0xF;
            if (type == obuType) return true;
            bool ext = (h & 4) != 0, hasSize = (h & 2) != 0;
            if (!hasSize) return false;
            int p = i + 1 + (ext ? 1 : 0);
            long size = 0; int shift = 0;
            while (p < d.Length) { byte b = d[p++]; size |= (long)(b & 0x7F) << shift; shift += 7; if ((b & 0x80) == 0 || shift > 56) break; }
            i = (int)Math.Min(int.MaxValue, p + size);
        }
        return false;
    }

    static bool HasHevcNal(ReadOnlySpan<byte> d, int nalType)
    {
        for (int i = 0; i + 3 < d.Length && i < 512; i++)
            if (d[i] == 0 && d[i + 1] == 0 && d[i + 2] == 1 && ((d[i + 3] >> 1) & 0x3F) == nalType) return true;
        return false;
    }

    static bool HasNal(ReadOnlySpan<byte> d, int nalType)
    {
        for (int i = 0; i + 3 < d.Length && i < 512; i++)
            if (d[i] == 0 && d[i + 1] == 0 && d[i + 2] == 1 && (d[i + 3] & 0x1F) == nalType) return true;
        return false;
    }

    // ================================================================ ritmo fixo
    long lastSubmitCaptured = -1;   // capturedFrames quando o último quadro foi entregue ao encoder
    long lastSubmitTicks;           // quando foi
    long lastTime100ns = -1;        // horário do último quadro entregue
    double lateScore;               // > 2: o encoder não está acompanhando o ritmo (placa disputada)
    long statLate, statSkipped;
    // testes: TELA_TEST_SLOWENC=ms simula o encoder demorando; TELA_TEST_NOLATE=1 volta ao ritmo antigo
    // (quadro descartado quando o encoder está ocupado), para comparar
    static readonly int testSlowEncMs = int.TryParse(Environment.GetEnvironmentVariable("TELA_TEST_SLOWENC"), out var ms) ? ms : 0;
    static readonly bool testNoLate = Environment.GetEnvironmentVariable("TELA_TEST_NOLATE") == "1";
    static readonly int testSlowForMs = int.TryParse(Environment.GetEnvironmentVariable("TELA_TEST_SLOWFOR"), out var sf) ? sf * 1000 : 0;

    long Captured() => Interlocked.Read(ref Source.capturedFrames);

    void TickLoop()
    {
        timeBeginPeriod(1);
        IntPtr timer = CreateWaitableTimerExW(IntPtr.Zero, null, 0x2 /*HIGH_RESOLUTION*/, 0x1F0003);
        long periodTicks = Stopwatch.Frequency / fps;
        lastOutAt = Stopwatch.GetTimestamp();
        long start = clock.ElapsedTicks;
        long n = 0;
        long lastStats = start;
        bool warnedNoFrames = false;
        try
        {
            while (running)
            {
                n++;
                Volatile.Write(ref tickBeat, Stopwatch.GetTimestamp());
                if (testHangTick && !light && n > fps * 3 && Interlocked.Exchange(ref hangTickUsed, 1) == 0) lock (gpuLock) Thread.Sleep(Timeout.Infinite);
                // (a conta inteira, e não n x intervalo arredondado: o ritmo se afastava ~14 ms por hora do horário dos quadros)
                long due = start + n * Stopwatch.Frequency / fps;
                long now = clock.ElapsedTicks;
                if (now > due + periodTicks * 4) { n = (now - start) * fps / Stopwatch.Frequency; continue; } // travou: pula
                WaitUntil(timer, due);

                // estatísticas e verificação da placa uma vez por segundo (antes de qualquer "continue")
                if (clock.ElapsedTicks - lastStats >= Stopwatch.Frequency)
                {
                    SendStats((clock.ElapsedTicks - lastStats) / (double)Stopwatch.Frequency);
                    lastStats = clock.ElapsedTicks;
                    var removed = device.DeviceRemovedReason;
                    if (removed.Failure) { Fail($"a placa de vídeo foi reiniciada (0x{removed.Code:X8})"); break; }
                    // a versão leve: recebendo quadros há 6 s sem devolver nenhum (na principal quem vigia é o app, pelas estatísticas)
                    if (light && Volatile.Read(ref inFlight) > 0 && Stopwatch.GetTimestamp() - Volatile.Read(ref lastOutAt) > Stopwatch.Frequency * 6)
                    { Fail("o codificador da versão leve parou de entregar imagens"); break; }
                    if (!warnedNoFrames && Captured() == 0 && clock.ElapsedTicks - start > Stopwatch.Frequency * 4)
                    {
                        warnedNoFrames = true;
                        Say(new { type = "video-warn", message = "Nenhuma imagem capturada ainda. A janela está minimizada?" });
                    }
                    // janela transmitida pela duplicação fechou (no WGC o próprio item avisa)
                    if (ddHwnd != IntPtr.Zero && !windowGone && !IsWindow(ddHwnd))
                    {
                        windowGone = true;
                        Say(new { type = "video-ended" });
                    }
                }

                if (Captured() == 0) continue;                  // nada capturado ainda

                // Jogo a ~60 quadros: a imagem nova às vezes chega 1 ou 2 ms DEPOIS da hora de mandar. Aí ia a anterior repetida, e
                // no quadro seguinte uma era pulada: uma tremida que se vê em movimento (simulado: 110 a 240 por minuto). Se a
                // captura vem nesse ritmo e a próxima está para chegar, espera até 4 ms por ela (sobram 0 a 50 por minuto).
                bool waited = false;
                if (main == null && !testNoLate && lateScore <= 2 && Captured() == lastSubmitCaptured && captureGap < periodTicks * 14 / 10)
                {
                    long until = due + Math.Min(Stopwatch.Frequency / 250, periodTicks / 4);
                    while (running && Captured() == lastSubmitCaptured && clock.ElapsedTicks < until) { waited = true; Thread.Sleep(1); }
                    if (!running) break;
                }

                // Até 1 ms antes do próximo intervalo este quadro ainda pode sair (com o horário real).
                long deadline = testNoLate ? 0 : due + periodTicks - Stopwatch.Frequency / 1000;
                bool offGrid = waited, encSlow = false;

                // Placa disputada por um jogo pesado (o encoder leva mais que um intervalo por quadro):
                // não gasta a vez dele repetindo uma imagem que já foi. Espera a próxima captura e manda
                // assim que ela chega; sem captura nova, só ~2 quadros/s para a transmissão não parecer morta.
                if (lateScore > 2 && !testNoLate && !forceKey && clock.ElapsedTicks - lastSubmitTicks < Stopwatch.Frequency / 2)
                {
                    while (running && Captured() == lastSubmitCaptured && clock.ElapsedTicks < deadline)
                    {
                        offGrid = true;
                        Thread.Sleep(1);
                    }
                    if (!running) break;
                    if (Captured() == lastSubmitCaptured) { statSkipped++; lateScore *= 0.97; continue; }
                }
                // o quadro anterior saiu fora do ritmo há pouco: não manda outro colado nele
                while (running && !testNoLate && clock.ElapsedTicks - lastSubmitTicks < periodTicks * 6 / 10 && clock.ElapsedTicks < deadline)
                {
                    offGrid = true;
                    Thread.Sleep(1);
                }

                // Encoder ainda ocupado com o quadro anterior (ou todas as texturas em uso: nunca
                // reescrever uma que ele ainda está lendo). Antes este quadro era descartado e só o
                // próximo intervalo tentava de novo: com o encoder levando 30 ms num jogo pesado, de
                // 30 quadros/s saíam 19. Agora espera ele liberar e manda na hora: saem tantos quadros
                // quanto a placa consegue.
                while (running && (Volatile.Read(ref needInput) <= 0 || Volatile.Read(ref inFlight) >= ringN - 1))
                {
                    if (Volatile.Read(ref needInput) > 0 && Volatile.Read(ref inFlight) >= ringN - 1 && GrowRing()) continue;
                    if (clock.ElapsedTicks >= deadline) break;
                    offGrid = true;
                    // "não está dando conta" = o quadro anterior já teve um intervalo inteiro e não ficou
                    // pronto (esperar porque o anterior saiu atrasado não conta: senão um soluço passageiro
                    // prendia a captura no modo de placa disputada para sempre)
                    if (clock.ElapsedTicks - lastSubmitTicks > periodTicks) encSlow = true;
                    Thread.Sleep(1);
                }
                if (!running) break;
                if (Volatile.Read(ref needInput) <= 0 || Volatile.Read(ref inFlight) >= ringN - 1)
                {
                    statDropped++;
                    if (clock.ElapsedTicks - lastSubmitTicks > periodTicks) lateScore = Math.Min(20, lateScore + 1);
                    continue;
                }
                long t100 = n * 10_000_000L / fps;
                // (em ponto flutuante: a conta inteira estourava depois de ~25 h de transmissão seguida)
                if (offGrid) t100 = (long)((clock.ElapsedTicks - start) * (10_000_000.0 / Stopwatch.Frequency));
                if (encSlow) { statLate++; lateScore = Math.Min(20, lateScore + 1); }
                else lateScore *= 0.9;
                if (t100 <= lastTime100ns) t100 = lastTime100ns + 1000; // sempre crescente
                Interlocked.Decrement(ref needInput);
                long capturedNow = Captured();
                if (SubmitFrame(t100))
                {
                    lastTime100ns = t100;
                    lastSubmitCaptured = capturedNow;
                    lastSubmitTicks = clock.ElapsedTicks;
                }
                else Interlocked.Increment(ref needInput); // devolve o crédito
            }
        }
        catch (Exception ex)
        {
            Fail("captura: " + ex.Message);
        }
        finally
        {
            if (timer != IntPtr.Zero) CloseHandle(timer);
            timeEndPeriod(1);
        }
    }

    void WaitUntil(IntPtr timer, long dueTicks)
    {
        long remaining = dueTicks - clock.ElapsedTicks;
        // 1 ms de folga girando a CPU até a hora exata (medido: mesma precisão dos 2 ms de antes, 0,003 ms em 99% das vezes, com
        // menos da metade do processador)
        long ms2 = Stopwatch.Frequency / 1000;
        if (timer == IntPtr.Zero) while (dueTicks - clock.ElapsedTicks > 2 * ms2) Thread.Sleep(1); // Windows sem o relógio de precisão
        if (timer != IntPtr.Zero && remaining > ms2)
        {
            long rel100ns = -(long)((remaining - ms2) * 10_000_000.0 / Stopwatch.Frequency);
            if (SetWaitableTimer(timer, ref rel100ns, 0, IntPtr.Zero, IntPtr.Zero, false))
                WaitForSingleObject(timer, 1000);
        }
        while (clock.ElapsedTicks < dueTicks) Thread.SpinWait(50);
    }

    bool SubmitFrame(long time100ns)
    {
        int idx = ringIndex;
        lock (gpuLock)
        {
            if (main != null)
            {
                if (!LightReady()) return false;
                Blt(vpIn!, vpOut[idx]);
            }
            else
            {
                if (vp == null || vpPending) return false; // a conversão está falhando (ver OnCapturedTexture)
                if (latestKept)
                {
                    if (vpIn == null) return false;
                    ToneMap();
                    ConvertImage(vpIn);
                }
                if (!imageReady) return false;
                context.CopyResource(nv12[idx], image!);
            }
            ringIndex = (ringIndex + 1) % ringN;
            // manda os comandos para a placa já (senão ficam na fila do D3D até alguém precisar deles
            // e o encoder espera à toa: com a placa disputada cada milissegundo de fila conta)
            context.Flush();
        }

        using var buffer = MediaFactory.MFCreateDXGISurfaceBuffer(typeof(ID3D11Texture2D).GUID, nv12[idx], 0, false);
        using (var b2 = buffer.QueryInterface<IMF2DBuffer>()) buffer.CurrentLength = (int)b2.ContiguousLength;
        using var sample = MediaFactory.MFCreateSample();
        sample.AddBuffer(buffer);
        sample.SampleTime = time100ns;
        sample.SampleDuration = 10_000_000L / fps;
        if (forceKey)
        {
            forceKey = false;
            // O bitrate mudou bastante desde que o buffer foi ajustado: acerta agora, que o quadro-chave vai sair de qualquer
            // jeito. Uma transmissão que começou com pouca banda e subiu ficava com o buffer pequeno (cenas pesadas borradas).
            int want = bitrateKbps;
            if (nvidia && Math.Abs(want - vbvKbps) * 4 > vbvKbps) { vbvKbps = want; SetCodec(CODECAPI_BufferSize, (uint)want * 1000 / (uint)fps * 8); }
            SetCodec(CODECAPI_ForceKeyFrame, 1u);
        }
        lock (submitTicks) submitTicks[time100ns] = clock.ElapsedTicks;
        Interlocked.Increment(ref inFlight);
        encoder.ProcessInput(0, sample, 0);
        return true;
    }

    void SendStats(double seconds)
    {
        if (light) return; // as estatísticas são as da versão principal
        long frames = Interlocked.Exchange(ref statFrames, 0);
        long bytes = Interlocked.Exchange(ref statBytes, 0);
        long captured = Interlocked.Exchange(ref statCaptured, 0);
        long keys = Interlocked.Exchange(ref statKeys, 0);
        long dropped = statDropped; statDropped = 0;
        long late = statLate; statLate = 0;
        long skipped = statSkipped; statSkipped = 0;
        double lat;
        lock (submitTicks) { lat = statLatency; statLatency = 0; if (submitTicks.Count > 100) submitTicks.Clear(); }
        Program.SendJson(new
        {
            type = "video-stats",
            textures = ringN, // de entrada do encoder: acima de 3 = ele atrasou em algum momento
            fps = Math.Round(frames / seconds, 1),
            captureFps = Math.Round(captured / seconds, 1),
            kbps = (int)(bytes * 8 / 1000 / seconds),
            dropped,
            late,      // quadros que esperaram o encoder liberar (saíram fora do ritmo, mas saíram)
            skipped,   // imagens repetidas que não foram codificadas (encoder sem folga)
            keys,
            encodeMs = frames > 0 ? Math.Round(lat / frames, 2) : 0,
            width = Width,
            height = Height,
            capture = CaptureMode,    // método da captura agora (muda ao refazer)
            convOk = !vpPending,      // false: a conversão da imagem está falhando (ver OnCapturedTexture)
            recaptures,
        });
    }

    // ================================================================ fim
    static readonly bool testHangStop = Environment.GetEnvironmentVariable("TELA_TEST_HANGSTOP") == "1";
    static int hangStopUsed;
    // teste: TELA_TEST_HANGTICK=1 prende o ritmo fixo depois de ~3 s, uma vez, com a trava da placa na mão (uma chamada que não volta)
    static readonly bool testHangTick = Environment.GetEnvironmentVariable("TELA_TEST_HANGTICK") == "1";
    static int hangTickUsed;

    volatile bool closing; // parando: imagens que ainda chegarem não valem mais
    public void Dispose()
    {
        running = false;
        closing = true;
        ddRunning = false;
        if (droppedHandler != null && Program.OnVideoDropped == droppedHandler) Program.OnVideoDropped = null;
        if (droppedHandler != null && Program.OnVideoDroppedLight == droppedHandler) Program.OnVideoDroppedLight = null;
        CurrentStep = "parar o encoder";
        bool tickDone = tickThread == null || tickThread.Join(3000);
        // A captura para antes do encoder: se ele ficar preso no driver, ela seguia ligada até o app fechar (placa trabalhando à
        // toa e, no Windows 10, a borda amarela na tela)
        if (!light)
        {
            CurrentStep = "parar a captura";
            if (tickDone) { try { StopCaptureOnly(); } catch { } }
            else
            {
                // O ritmo ficou preso numa chamada da placa, talvez segurando a trava (gpuLock): só manda o Windows parar, sem
                // esperar por ela nem soltar o que ele ainda pode estar usando
                try { if (framePool != null) framePool.FrameArrived -= OnFrameArrived; } catch { }
                try { session?.Dispose(); } catch { }
            }
            CurrentStep = "parar o encoder";
        }
        // teste: TELA_TEST_HANGSTOP=1 faz a primeira parada do encoder ficar presa para sempre (como a placa do Doge)
        if (testHangStop && !light && Interlocked.Exchange(ref hangStopUsed, 1) == 0) Thread.Sleep(Timeout.Infinite);
        // (cada chamada no seu try: com o encoder em erro, um aviso recusado pulava o Shutdown, que é
        //  o que solta a thread de eventos; aí eram 3 s de espera e os objetos da placa ficavam presos)
        try { encoder?.ProcessMessage(TMessageType.MessageNotifyEndOfStream, UIntPtr.Zero); } catch { }
        try { encoder?.ProcessMessage(TMessageType.MessageNotifyEndStreaming, UIntPtr.Zero); } catch { }
        try { using var shutdown = encoder?.QueryInterfaceOrNull<IMFShutdown>(); shutdown?.Shutdown(); } catch { }
        bool eventDone = eventThread == null || eventThread.Join(3000);
        if (!tickDone || !eventDone)
        {
            // uma thread ainda está presa numa chamada da placa (ex.: placa resetando): liberar
            // agora faria ela usar objetos já destruídos e o helper cair (levando o áudio junto).
            // Melhor vazar esses objetos do que derrubar o processo.
            Log("threads do vídeo não pararam a tempo: objetos da placa não foram liberados");
            return;
        }
        CurrentStep = "liberar a placa de vídeo";
        ReleaseAll();
        CurrentStep = "-";
    }

    /// Libera tudo o que uma tentativa de início criou (também usado entre tentativas que falham).
    void ReleaseAll()
    {
        ReleaseDd();
        CloseWgc();
        if (codecApi != IntPtr.Zero) { Marshal.Release(codecApi); codecApi = IntPtr.Zero; }
        lock (gpuLock)
        {
            try { vpIn?.Dispose(); imageOut?.Dispose(); vp?.Dispose(); vpEnum?.Dispose(); image?.Dispose(); } catch { }
            imageOut = null; image = null; imageReady = false; latestKept = false;
            for (int i = 0; i < Ring; i++)
            {
                try { vpOut[i]?.Dispose(); nv12[i]?.Dispose(); } catch { }
                vpOut[i] = null!; nv12[i] = null!;
            }
            ringN = RingStart; ringMax = Ring; ringIndex = 0;
            try { latest?.Dispose(); } catch { }
            try { toneMapper?.Dispose(); } catch { }
            toneMapper = null; hdr = false; toneMappedAt = -1;
            vpIn = null; vp = null; vpEnum = null; latest = null; latestW = latestH = 0;
        }
        try { events?.Dispose(); } catch { }
        try { using var sd = encoder?.QueryInterfaceOrNull<IMFShutdown>(); sd?.Shutdown(); } catch { }
        try { encoder?.Dispose(); } catch { }
        try { deviceManager?.Dispose(); } catch { }
        events = null!; encoder = null!; deviceManager = null!;
        try { (winrtDevice as IDisposable)?.Dispose(); } catch { }
        winrtDevice = null!;
        try { videoContext?.Dispose(); videoDevice?.Dispose(); } catch { }
        // (Flush: o D3D só destrói de verdade o que foi solto quando a fila dele anda)
        try { if (!light) { context?.ClearState(); context?.Flush(); } } catch { }
        try { context?.Dispose(); device?.Dispose(); } catch { }
        videoContext = null!; videoDevice = null!; context = null!; device = null!;
        sequenceHeader = null;
        Volatile.Write(ref capturedFrames, 0);
        Volatile.Write(ref inFlight, 0);
        Volatile.Write(ref needInput, 0);
    }

    // ================================================================ interop
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT pt, uint flags);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; }
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr mon, ref MONITORINFO mi);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out RECT rect, int size);
    [DllImport("d3d11.dll")] static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgiDevice, out IntPtr graphicsDevice);
    [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
    [DllImport("winmm.dll")] static extern uint timeEndPeriod(uint ms);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateWaitableTimerExW(IntPtr attrs, string? name, uint flags, uint access);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetWaitableTimer(IntPtr timer, ref long due, int period, IntPtr cb, IntPtr arg, bool resume);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

    static readonly Guid IID_IGraphicsCaptureItemInterop = new("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356");
    static readonly Guid IID_GraphicsCaptureItem = new("79C3F95B-31F7-4EC2-A464-632EF5D30760");
    static readonly Guid IID_IDirect3DDxgiInterfaceAccess = new("A9B3D012-3DF2-4EE3-B8D1-8695F457D3C1");

    internal static GraphicsCaptureItem CreateItem(IntPtr window, IntPtr monitor)
    {
        var factory = ActivationFactory.Get("Windows.Graphics.Capture.GraphicsCaptureItem");
        Guid iidInterop = IID_IGraphicsCaptureItemInterop;
        Marshal.QueryInterface(factory.ThisPtr, ref iidInterop, out IntPtr interop).CheckHr("IGraphicsCaptureItemInterop");
        try
        {
            var vtbl = *(IntPtr**)interop;
            Guid iidItem = IID_GraphicsCaptureItem;
            IntPtr result;
            int hr = window != IntPtr.Zero
                ? ((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, Guid*, IntPtr*, int>)vtbl[3])(interop, window, &iidItem, &result)
                : ((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, Guid*, IntPtr*, int>)vtbl[4])(interop, monitor, &iidItem, &result);
            hr.CheckHr(window != IntPtr.Zero ? "CreateForWindow" : "CreateForMonitor");
            var item = GraphicsCaptureItem.FromAbi(result);
            Marshal.Release(result);
            return item;
        }
        finally { Marshal.Release(interop); }
    }

    // GraphicsCaptureSession.MinUpdateInterval (Windows 11 24H2+). O projeto compila com a descrição
    // do Windows 11 22H2, que ainda não tem essa propriedade: chama pela interface direto. Lê antes e
    // confere depois: só vale se a propriedade guardou exatamente o intervalo pedido.
    static readonly Guid IID_IGraphicsCaptureSession5 = new("67C0EA62-1F85-5061-925A-239BE0AC09CB");
    static bool TrySetMinUpdateInterval(GraphicsCaptureSession s, long ticks100ns)
    {
        if (!ApiInformation.IsPropertyPresent("Windows.Graphics.Capture.GraphicsCaptureSession", "MinUpdateInterval")) return false;
        IntPtr unk = MarshalInspectable<GraphicsCaptureSession>.FromManaged(s);
        try
        {
            Guid iid = IID_IGraphicsCaptureSession5;
            if (Marshal.QueryInterface(unk, ref iid, out IntPtr p5) != 0) return false;
            try
            {
                var vtbl = *(IntPtr**)p5;
                var get = (delegate* unmanaged[Stdcall]<IntPtr, long*, int>)vtbl[6];
                var put = (delegate* unmanaged[Stdcall]<IntPtr, long, int>)vtbl[7];
                long before = -1, after = -1;
                if (get(p5, &before) < 0 || before < 0 || before > 10_000_000) return false;
                if (put(p5, ticks100ns) < 0) return false;
                return get(p5, &after) >= 0 && after == ticks100ns;
            }
            finally { Marshal.Release(p5); }
        }
        finally { Marshal.Release(unk); }
    }

    internal static IntPtr GetDxgiInterface(IntPtr surface, Guid iid)
    {
        Guid iidAccess = IID_IDirect3DDxgiInterfaceAccess;
        Marshal.QueryInterface(surface, ref iidAccess, out IntPtr access).CheckHr("IDirect3DDxgiInterfaceAccess");
        try
        {
            var vtbl = *(IntPtr**)access;
            IntPtr result;
            ((delegate* unmanaged[Stdcall]<IntPtr, Guid*, IntPtr*, int>)vtbl[3])(access, &iid, &result).CheckHr("GetInterface");
            return result;
        }
        finally { Marshal.Release(access); }
    }
}

static class HrExtensions
{
    public static void CheckHr(this int hr, string what)
    {
        if (hr < 0) throw new Exception($"{what} falhou: 0x{hr:X8}");
    }
}
