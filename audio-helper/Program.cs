// AudioHelper: captura de áudio por app (process loopback, Win10 2004+) e de vídeo (WGC + H.264 por hardware).
//
// Protocolo:
//   stdin  -> uma linha JSON por comando; "id" (opcional) volta na resposta:
//             {"id":1,"cmd":"list","selfPid":123}
//             {"id":2,"cmd":"start","mode":"all-except","selfPid":123}   (tudo exceto Discord e o próprio app)
//             {"id":3,"cmd":"start","mode":"app","pid":456,"selfPid":123} (só um app e seus filhos)
//             (o "all-except" aceita "block":["chrome.exe",...]: programas que a pessoa não quer no som; "audio-block" troca a
//              lista com a transmissão no ar e "audio-sources" diz o que pode ser bloqueado)
//             {"id":4,"cmd":"stop"}
//             {"id":5,"cmd":"video-start", ...} / video-stop / video-key / video-bitrate
//             video-light-start {maxWidth,maxHeight,fps,kbps}: liga a versão leve da transmissão em andamento (só quando
//              alguém precisa dela); video-key e video-bitrate com "light":true valem para ela
//   stdout -> pacotes [tipo:1 byte][tamanho:uint32 LE][dados]
//             1 = JSON, 2 = PCM s16le estéreo 48 kHz, 3 = quadro H.264 ([flags][int64 µs][Annex B]),
//             4 = PCM do PC inteiro (clipes), 5 = quadro da versão leve (mesmo formato do 3)
using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using NAudio.CoreAudioApi;
using NAudio.Wave;

static class Program
{
    public const int SampleRate = 48000;
    public const int Channels = 2;
    static Mixer? mixer;
    static volatile VideoStreamer? video; // só a thread "video-cmd" cria/encerra
    static volatile VideoStreamer? videoLight; // a versão leve da mesma tela (2ª qualidade), quando alguém precisa
    static GameWatcher? gameWatcher;
    static Mixer? clipMixer; // áudio do PC inteiro (menos este app) para os clipes

    // ---- saída: fila com escritor próprio; quem captura nunca fica preso esperando o app ler ----
    static readonly BlockingCollection<byte[]> outQueue = new(new ConcurrentQueue<byte[]>(), 400);
    static readonly Stream stdout = Console.OpenStandardOutput();

    /// Chamado quando um quadro de vídeo teve que ser descartado (app não está lendo rápido o bastante).
    public static Action? OnVideoDropped;
    public static Action? OnVideoDroppedLight;

    static void StartWriter()
    {
        new Thread(() =>
        {
            try
            {
                foreach (var p in outQueue.GetConsumingEnumerable()) stdout.Write(p);
            }
            catch
            {
                // o app fechou o pipe. NÃO sair na hora: encerrar com a captura "process loopback"
                // ligada derruba o serviço de áudio do Windows. Descarta o que chegar e deixa o Main
                // ver o stdin fechado e parar tudo direito.
                try { foreach (var _ in outQueue.GetConsumingEnumerable()) { } } catch { }
            }
        }) { IsBackground = true, Name = "stdout" }.Start();
    }

    public static void Send(byte type, ReadOnlySpan<byte> data)
    {
        var p = new byte[5 + data.Length];
        p[0] = type;
        BinaryPrimitives.WriteUInt32LittleEndian(p.AsSpan(1), (uint)data.Length);
        data.CopyTo(p.AsSpan(5));
        if (type == 1) { outQueue.Add(p); return; }       // mensagens nunca são descartadas
        if (!outQueue.TryAdd(p)) { if (type == 3) OnVideoDropped?.Invoke(); else if (type == 5) OnVideoDroppedLight?.Invoke(); }
    }

    public static void SendJson(object obj) => Send(1, JsonSerializer.SerializeToUtf8Bytes(obj));

    // ---- vídeo numa fila própria: uma chamada da placa que trava (driver, notebook com duas placas)
    // não pode deixar o som e a lista de programas sem resposta
    static readonly BlockingCollection<(string what, Action run)> videoQueue = new();
    static long videoBusySince;       // Stopwatch.GetTimestamp() do comando em andamento; 0 = livre
    static volatile string videoBusyWhat = "";
    static int videoGen;              // cada video-start/stop novo invalida os anteriores
    static volatile bool videoStuckWarned;
    static Timer? videoWatchdog;
    static int videoHungChecks;
    const double VideoStuckSecs = 12;

    static double VideoBusySecs()
    {
        long since = Volatile.Read(ref videoBusySince);
        return since == 0 ? 0 : (Stopwatch.GetTimestamp() - since) / (double)Stopwatch.Frequency;
    }

    static string StuckMessage() =>
        $"a placa de vídeo travou ao {videoBusyWhat} (etapa: {VideoStreamer.CurrentStep}); o som continua funcionando, " +
        "mas a captura nativa só volta reiniciando o app";

    static void StartVideoWorker()
    {
        new Thread(() =>
        {
            foreach (var (what, run) in videoQueue.GetConsumingEnumerable())
            {
                videoBusyWhat = what;
                Volatile.Write(ref videoBusySince, Stopwatch.GetTimestamp());
                try { run(); } catch { }
                Volatile.Write(ref videoBusySince, 0);
                if (videoStuckWarned)
                {
                    videoStuckWarned = false;
                    SendJson(new { type = "warn", message = $"A placa de vídeo destravou ({what})" });
                }
            }
        }) { IsBackground = true, Name = "video-cmd" }.Start();
        videoWatchdog = new Timer(_ =>
        {
            if (!videoStuckWarned && VideoBusySecs() > VideoStuckSecs)
            {
                videoStuckWarned = true;
                SendJson(new { type = "video-stuck", message = StuckMessage() });
            }
            // A transmissão no ar parou dentro de uma chamada da placa: não saem quadros nem estatísticas, e o app esperava para
            // sempre com a tela congelada para todos. Duas conferências seguidas (a volta da suspensão não conta) e avisa.
            var v = video;
            if (v != null && VideoBusySecs() == 0 && v.TickSilentSecs > 8) { if (++videoHungChecks >= 2) { videoHungChecks = 0; v.FailHung(); } }
            else videoHungChecks = 0;
        }, null, 2000, 2000);
    }

    /// O comando de vídeo em andamento passou para outra etapa: o tempo de "placa travada" conta de novo a partir daqui
    /// (desligar a captura antiga e abrir a nova são esperas separadas; somadas passavam dos 12 s sem nada travado).
    static void VideoPhase(string what)
    {
        videoBusyWhat = what;
        if (Volatile.Read(ref videoBusySince) != 0) Volatile.Write(ref videoBusySince, Stopwatch.GetTimestamp());
    }

    // Desligar o encoder pode ficar preso dentro do driver da placa (o Doge, 2026-11-22: "parar o encoder" preso para
    // sempre, e a captura pela placa só voltava reiniciando o app). Desliga cada captura numa thread própria e espera
    // até 7 s: presa além disso, ela fica para trás (os objetos dela vazam) e a fila de vídeo segue livre; o próximo
    // início abre um encoder novo. (O som não passa por aqui: continua normal.)
    const int DisposeWaitMs = 7000;
    static int abandonedVideo;
    static void DisposeVideos(params VideoStreamer?[] list)
    {
        var threads = new List<Thread>();
        foreach (var v in list)
        {
            if (v == null) continue;
            var t = new Thread(() => { try { v.Dispose(); } catch { } }) { IsBackground = true, Name = "video-dispose" };
            t.Start();
            threads.Add(t);
        }
        long end = Environment.TickCount64 + DisposeWaitMs;
        bool stuck = false;
        foreach (var t in threads) if (!t.Join((int)Math.Max(0, end - Environment.TickCount64))) stuck = true;
        if (threads.Count > 0) Collect(1000);
        if (!stuck) return;
        int n = Interlocked.Increment(ref abandonedVideo);
        Console.Error.WriteLine($"[video] encoder preso ao desligar ({VideoStreamer.CurrentStep}): deixado para trás ({n})");
        SendJson(new { type = "warn", message = $"A placa de vídeo não soltou o encoder em {DisposeWaitMs / 1000} s (etapa: {VideoStreamer.CurrentStep}): ele ficou para trás e a captura segue com um encoder novo ({n}ª vez)" });
    }

    // Os objetos da captura do Windows (WinRT) só soltam a placa de vídeo quando o .NET os recolhe, e com pouco lixo isso
    // podia nunca acontecer: depois de parar de transmitir, o auxiliar seguia com tudo na memória da placa (128 MB medidos
    // em 4K) até o app fechar. Numa thread própria e com prazo: soltar objeto da placa pode travar junto com o driver.
    static void Collect(int waitMs)
    {
        var t = new Thread(() => { for (int i = 0; i < 2; i++) { GC.Collect(); GC.WaitForPendingFinalizers(); } }) { IsBackground = true, Name = "video-collect" };
        t.Start();
        t.Join(waitMs);
    }
    static int collectSoon;
    /// O mesmo, daqui a 1 s e no máximo uma vez por segundo (janela sendo redimensionada).
    public static void CollectSoon()
    {
        if (Interlocked.Exchange(ref collectSoon, 1) == 0) Task.Delay(1000).ContinueWith(_ => { Volatile.Write(ref collectSoon, 0); Collect(0); });
    }

    /// Põe um comando de vídeo na fila. Se a placa já está travada, responde erro na hora
    /// (quiet: comandos sem resposta, como bitrate/keyframe, só são descartados).
    static void VideoCmd(int? id, string what, Action run, bool quiet = false)
    {
        if (VideoBusySecs() > VideoStuckSecs)
        {
            if (!quiet) SendJson(new { id, type = "error", message = StuckMessage() });
            return;
        }
        videoQueue.Add((what, () =>
        {
            try { run(); }
            catch (Exception ex) { if (!quiet) SendJson(new { id, type = "error", message = ex.Message }); }
        }));
    }

    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    static async Task Main()
    {
        // Coordenadas de tela em pixels de verdade. Sem isto o Windows entrega ao helper as posições
        // de monitores e janelas já divididas pela escala (125%, 150%...): no Windows 10 um monitor
        // 1080p a 125% era transmitido em 1536x864, e o recorte de uma janela num segundo monitor
        // podia sair deslocado. (-4 = "por monitor, versão 2"; antes de qualquer outra chamada.)
        try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); }
        catch { try { SetProcessDPIAware(); } catch { } }
        // teste da ordem das placas (sem placa nenhuma, casos de mentira): imprime e sai
        if (Environment.GetCommandLineArgs().Contains("--selftest-order")) { Console.Out.WriteLine(VideoStreamer.SelfTestOrder()); return; }
        // quem o "tudo exceto Discord" capturaria (árvores de mentira; nada de som)
        if (Environment.GetCommandLineArgs().Contains("--selftest-audio-roots")) { Console.Out.WriteLine(AudioApps.SelfTestRoots()); return; }
        // no PC de verdade, SEM capturar nada (só lê as sessões de áudio, como a lista de programas): --audio-roots <pid do app>
        {
            var al = Environment.GetCommandLineArgs();
            int ai = Array.IndexOf(al, "--audio-roots");
            if (ai > 0)
            {
                int asp = ai + 1 < al.Length && int.TryParse(al[ai + 1], out var v) ? v : 0;
                var amap = ProcTree.Snapshot();
                string N(IEnumerable<int> ps) => string.Join(", ", ps.Select(p => (amap.TryGetValue(p, out var i) ? i.Exe : "?") + ":" + p));
                Console.Out.WriteLine(JsonSerializer.Serialize(new
                {
                    allExcept = N(AudioApps.CaptureRoots(amap, asp)),
                    sources = AudioApps.Sources(asp),
                    list = N(AudioApps.SessionRoots(amap, asp)),
                    voiceApps = N(amap.Keys.Where(p => ProcTree.IsVoiceApp(p, amap))),
                }));
                return;
            }
        }
        // teste de captura com jogo: cada passo roda num processo separado (ver CaptureTest.cs)
        var cl = Environment.GetCommandLineArgs();
        if (cl.Length > 1 && cl[1] == "--captest-step") { CaptureTest.RunStepMain(cl[1..]); return; }
        if (cl.Length > 1 && cl[1] == "--captest-fakegame") { CaptureTest.RunFakeGame(cl[1..]); return; }
        // ajuste da NVIDIA por jogo (ver NvDrs.cs): --nv-present <exe> <get|on|auto> [--out <arquivo>]
        // (--out: a versão com permissão de administrador escreve o resultado num arquivo, porque não tem como devolver
        // pela saída) e, só para os testes, --nv-delete-profile <nome>
        if (cl.Length > 3 && cl[1] == "--nv-present")
        {
            var res = cl[3] == "get" ? NvDrs.Get(cl[2]) : NvDrs.Set(cl[2], cl[3] == "on" ? NvDrs.PreferLayered : NvDrs.Auto);
            int oi = Array.IndexOf(cl, "--out");
            if (oi > 0 && oi + 1 < cl.Length) File.WriteAllText(cl[oi + 1], res.ToJsonString());
            else Console.Out.WriteLine(res.ToJsonString());
            return;
        }
        if (cl.Length > 2 && cl[1] == "--nv-delete-profile") { Console.Out.WriteLine(NvDrs.DeleteProfile(cl[2]).ToJsonString()); return; }
        // registro de falhas do Windows (teste): --crash-info-parse <pid> lê o XML do wevtutil pela entrada
        if (cl.Length > 2 && cl[1] == "--crash-info-parse")
        {
            Console.Out.WriteLine(CrashInfo.Parse(Console.In.ReadToEnd(), int.TryParse(cl[2], out var cpid) ? cpid : 0)?.ToJsonString() ?? "null");
            return;
        }
        StartWriter();
        StartVideoWorker();
        SendJson(new { type = "ready" });
        // Os comandos chegam em UTF-8 (o JSON do app). Console.In leria na página de código do
        // Windows, e um programa com acento no nome nunca batia com o nome que o mixer mandava (o
        // volume daquele programa não mudava).
        using var stdin = new StreamReader(Console.OpenStandardInput(), new System.Text.UTF8Encoding(false));
        string? line;
        while ((line = await stdin.ReadLineAsync()) != null)
        {
            int? id = null;
            try
            {
                using var doc = JsonDocument.Parse(line);
                var root = doc.RootElement;
                if (root.TryGetProperty("id", out var idEl) && idEl.ValueKind == JsonValueKind.Number) id = idEl.GetInt32();
                var cmd = root.GetProperty("cmd").GetString();
                int selfPid = root.TryGetProperty("selfPid", out var sp) ? sp.GetInt32() : 0;
                switch (cmd)
                {
                    case "list":
                        SendJson(new { id, type = "list", apps = AudioApps.List(selfPid), devices = AudioApps.Devices(selfPid) });
                        break;
                    case "start":
                        mixer?.Dispose();
                        mixer = null;
                        var mode = root.GetProperty("mode").GetString();
                        int pid = root.TryGetProperty("pid", out var p) ? p.GetInt32() : 0;
                        if (mode == "app" && AudioApps.TreeHasForbidden(pid, selfPid))
                            throw new Exception(AudioApps.IsVoiceApp(pid)
                                ? "esse é o programa do seu microfone: capturar ele mandaria a sua voz para a transmissão"
                                : "esse programa abre o Discord, o programa do microfone ou este app: escolha \"Todo o som do PC, exceto Discord\"");
                        if (root.TryGetProperty("block", out var bl)) AudioBlock.Set(bl);
                        string? devId = mode == "device" && root.TryGetProperty("device", out var dv) ? dv.GetString() : null;
                        if (mode == "device" && string.IsNullOrEmpty(devId)) throw new Exception("saída de som não informada");
                        mixer = devId != null
                            ? new Mixer(0, selfPid, deviceId: devId)
                            : new Mixer(mode == "app" ? pid : 0, selfPid);
                        mixer.Start();
                        SendJson(new { id, type = "started" });
                        break;
                    case "stop":
                        mixer?.Dispose();
                        mixer = null;
                        SendJson(new { id, type = "stopped" });
                        break;

                    case "video-start":
                    {
                        var t = root.GetProperty("target");
                        var target = new VideoTarget(
                            t.GetProperty("type").GetString()!,
                            t.TryGetProperty("hwnd", out var h) ? h.GetInt64() : 0,
                            t.TryGetProperty("x", out var x) ? x.GetInt32() : 0,
                            t.TryGetProperty("y", out var y) ? y.GetInt32() : 0);
                        if (t.TryGetProperty("crop", out var cr) && cr.ValueKind == JsonValueKind.Object)
                        {
                            double F(string k, double d) => cr.TryGetProperty(k, out var e) ? Math.Clamp(e.GetDouble(), 0, 1) : d;
                            target = target with { CropX = F("x", 0), CropY = F("y", 0), CropW = Math.Max(0.05, F("w", 1)), CropH = Math.Max(0.05, F("h", 1)) };
                        }
                        string vcodec = root.TryGetProperty("codec", out var vc) ? vc.GetString() ?? "h264" : "h264";
                        int vfps = root.GetProperty("fps").GetInt32(), vkbps = root.GetProperty("kbps").GetInt32();
                        int vmaxW = root.GetProperty("maxWidth").GetInt32(), vmaxH = root.GetProperty("maxHeight").GetInt32();
                        int gen = Interlocked.Increment(ref videoGen);
                        var vid = id;
                        VideoCmd(id, "iniciar a captura", () =>
                        {
                            if (video != null || videoLight != null)
                            {
                                VideoPhase("parar a captura anterior");
                                DisposeVideos(videoLight, video);
                                videoLight = null;
                                video = null;
                            }
                            VideoPhase("iniciar a captura");
                            var v = new VideoStreamer(vfps, vkbps, vcodec);
                            try { v.Start(target, vmaxW, vmaxH); }
                            catch { v.Dispose(); throw; }
                            // demorou e o app já desistiu (pediu outra coisa): não deixa capturando sozinho
                            if (Volatile.Read(ref videoGen) != gen) { v.Dispose(); throw new Exception("início cancelado"); }
                            video = v;
                            SendJson(new { id = vid, type = "video-started", width = v.Width, height = v.Height, encoder = v.EncoderName, codec = v.Codec, minQp = v.MinQp,
                                adapter = v.AdapterName, capture = v.CaptureMode });
                        });
                        break;
                    }
                    case "video-light-start":
                    {
                        // versão leve: menor e a menos quadros por segundo, para miniaturas e redes fracas. É um extra: se a
                        // placa não abrir um segundo encoder, a transmissão segue só com a principal. Fica ligada até o fim
                        // da transmissão (ligar e desligar encoder no meio do jogo já travou a placa de um amigo).
                        int L(string k, int d) => root.TryGetProperty(k, out var e) && e.ValueKind == JsonValueKind.Number ? e.GetInt32() : d;
                        int lW = L("maxWidth", 960), lH = L("maxHeight", 540), lFps = L("fps", 30), lKbps = L("kbps", 1800);
                        var vid = id;
                        VideoCmd(id, "iniciar a versão leve", () =>
                        {
                            var v = video ?? throw new Exception("a captura nativa não está ligada");
                            var lv = videoLight;
                            if (lv == null)
                            {
                                if (lW >= v.Width && lH >= v.Height) throw new Exception("a transmissão já é pequena");
                                lv = new VideoStreamer(v, lFps, lKbps);
                                try { lv.StartLight(lW, lH); } catch { lv.Dispose(); throw; }
                                videoLight = lv;
                            }
                            SendJson(new { id = vid, type = "video-light-started", width = lv.Width, height = lv.Height });
                        });
                        break;
                    }
                    case "video-stop":
                    {
                        Interlocked.Increment(ref videoGen);
                        var vid = id;
                        VideoCmd(id, "parar a captura", () =>
                        {
                            DisposeVideos(videoLight, video);
                            videoLight = null;
                            video = null;
                            SendJson(new { id = vid, type = "video-stopped" });
                        });
                        break;
                    }
                    case "video-recapture":
                    {
                        // refaz só a captura, com o encoder ligado (ver VideoStreamer.Recapture)
                        string rmode = root.TryGetProperty("mode", out var rm) && rm.GetString() == "other" ? "other" : "same";
                        var vid = id;
                        VideoCmd(id, "refazer a captura", () =>
                        {
                            var v = video ?? throw new Exception("a captura nativa não está ligada");
                            string method = v.Recapture(rmode);
                            videoLight?.RequestKeyFrame(); // (usa a imagem da principal: não tem captura para refazer)
                            SendJson(new { id = vid, type = "video-recaptured", method });
                        });
                        break;
                    }
                    case "sysaudio-start":
                        clipMixer?.Dispose();
                        clipMixer = new Mixer(selfPid, selfPid, ProcessLoopbackMode.ExcludeTargetProcessTree, 4);
                        clipMixer.Start();
                        SendJson(new { id, type = "sysaudio-started" });
                        break;
                    case "sysaudio-stop":
                        clipMixer?.Dispose();
                        clipMixer = null;
                        SendJson(new { id, type = "sysaudio-stopped" });
                        break;
                    case "game-watch":
                        gameWatcher?.Dispose();
                        gameWatcher = root.TryGetProperty("on", out var on) && on.GetBoolean() ? new GameWatcher(selfPid) : null;
                        SendJson(new { id, type = "game-watch", on = gameWatcher != null });
                        break;
                    case "captest":
                    {
                        // teste de captura com jogo (demora até alguns minutos: roda numa thread própria e manda o
                        // andamento como "captest-progress")
                        int csecs = root.TryGetProperty("secs", out var cs) && cs.ValueKind == JsonValueKind.Number ? cs.GetInt32() : 5;
                        if (CaptureTest.Running) { SendJson(new { id, type = "error", message = "o teste de captura já está rodando" }); break; }
                        var cid = id;
                        new Thread(() =>
                        {
                            try { SendJson(new { id = cid, type = "captest", report = CaptureTest.Run(selfPid, csecs, m => SendJson(m)) }); }
                            catch (Exception cex) { SendJson(new { id = cid, type = "error", message = cex.Message }); }
                        }) { IsBackground = true, Name = "captest" }.Start();
                        break;
                    }
                    case "nv-present":
                    {
                        // "Método de apresentação Vulkan/OpenGL" da NVIDIA para um jogo: get | on | auto. Se o driver pedir
                        // administrador, roda uma cópia com permissão (o Windows pergunta) e lê o resultado dela.
                        string nexe = root.TryGetProperty("exe", out var ne) ? ne.GetString() ?? "" : "";
                        string nact = root.TryGetProperty("action", out var na) ? na.GetString() ?? "get" : "get";
                        bool nelev = root.TryGetProperty("elevate", out var nel) && nel.ValueKind == JsonValueKind.True;
                        var nid = id;
                        Task.Run(() =>
                        {
                            System.Text.Json.Nodes.JsonObject res;
                            if (nexe.Length == 0 || nexe.Length > 260 || nexe.IndexOfAny(new[] { '"', '\\', '/' }) >= 0) res = new() { ["error"] = "nome de jogo inválido" };
                            else if (nact == "get") res = NvDrs.Get(nexe);
                            else
                            {
                                uint val = nact == "on" ? NvDrs.PreferLayered : NvDrs.Auto;
                                res = NvDrs.Set(nexe, val);
                                if (nelev && res["needAdmin"]?.GetValue<bool>() == true)
                                {
                                    string tmp = Path.Combine(Path.GetTempPath(), $"tela-nv-{Environment.ProcessId}-{Environment.TickCount64}.json");
                                    try
                                    {
                                        var psi = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden };
                                        foreach (var a in new[] { "--nv-present", nexe, nact == "on" ? "on" : "auto", "--out", tmp }) psi.ArgumentList.Add(a);
                                        using var ep = Process.Start(psi);
                                        if (ep != null && ep.WaitForExit(60000) && File.Exists(tmp))
                                        {
                                            if (System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(tmp)) is System.Text.Json.Nodes.JsonObject eo) { res = eo; res["elevated"] = true; }
                                        }
                                        else res["error"] = "a cópia com permissão de administrador não respondeu";
                                    }
                                    catch (System.ComponentModel.Win32Exception wex) when (wex.NativeErrorCode == 1223) { res["error"] = "a pessoa não deu a permissão do Windows"; res["declined"] = true; }
                                    catch (Exception eex) { res["error"] = "permissão de administrador: " + eex.Message; }
                                    finally { try { File.Delete(tmp); } catch { } }
                                }
                            }
                            SendJson(new { id = nid, type = "nv-present", result = res });
                        });
                        break;
                    }
                    case "crash-info":
                    {
                        // o que o Windows anotou sobre a queda de um auxiliar anterior (pid) desde "since" (ms)
                        int cpid = root.TryGetProperty("pid", out var cp) && cp.ValueKind == JsonValueKind.Number ? cp.GetInt32() : 0;
                        long csince = root.TryGetProperty("since", out var cse) && cse.ValueKind == JsonValueKind.Number ? cse.GetInt64() : 0;
                        var cid = id;
                        Task.Run(() =>
                        {
                            object? info = null;
                            try { info = CrashInfo.FindWithRetry(cpid, csince > 0 ? DateTimeOffset.FromUnixTimeMilliseconds(csince).UtcDateTime : DateTime.UtcNow.AddMinutes(-2), 6000); }
                            catch (Exception cex) { info = new { error = cex.Message }; }
                            SendJson(new { id = cid, type = "crash-info", info });
                        });
                        break;
                    }
                    case "video-diag":
                    {
                        var vid = id;
                        VideoCmd(id, "listar placas/encoders", () => SendJson(new { id = vid, type = "video-diag", info = VideoStreamer.Diagnose() }));
                        break;
                    }
                    case "video-key":
                    {
                        bool lk = root.TryGetProperty("light", out var lkp) && lkp.ValueKind == JsonValueKind.True;
                        VideoCmd(null, "pedir quadro-chave", () => (lk ? videoLight : video)?.RequestKeyFrame(), quiet: true);
                        break;
                    }
                    case "boost":
                    {
                        var pids = new List<int>();
                        if (root.TryGetProperty("pids", out var pl)) foreach (var e in pl.EnumerateArray()) pids.Add(e.GetInt32());
                        bool high = !root.TryGetProperty("on", out var bo) || bo.GetBoolean();
                        var got = Priority.Boost(pids, high);
                        SendJson(new { id, type = "boost", result = got.ToDictionary(k => k.Key.ToString(), k => k.Value) });
                        break;
                    }
                    case "usage":
                    {
                        // quanto o app (pids) e a transmissão (este processo) estão usando do PC (ver Usage.cs)
                        var upids = new HashSet<int>();
                        if (root.TryGetProperty("pids", out var upl) && upl.ValueKind == JsonValueKind.Array) foreach (var e in upl.EnumerateArray()) upids.Add(e.GetInt32());
                        var uid = id;
                        Task.Run(() =>
                        {
                            try { SendJson(new { id = uid, type = "usage", usage = Usage.Read(upids) }); }
                            catch (Exception uex) { SendJson(new { id = uid, type = "error", message = "uso do PC: " + uex.Message }); }
                        });
                        break;
                    }
                    case "media-key":
                        MediaKeys.Press(root.TryGetProperty("key", out var mk) ? mk.GetString() ?? "playpause" : "playpause");
                        break;
                    case "audio-gain":
                    {
                        var exe = root.GetProperty("exe").GetString() ?? "";
                        float g = (float)Math.Clamp(root.GetProperty("gain").GetDouble(), 0, 2);
                        if (exe.Length > 0) { if (Math.Abs(g - 1) < 0.001) AudioGains.ByExe.TryRemove(exe, out _); else AudioGains.ByExe[exe] = g; }
                        if (id != null) SendJson(new { id, type = "audio-gain" });
                        break;
                    }
                    case "audio-block":
                        AudioBlock.Set(root.GetProperty("exes"));
                        mixer?.Rescan(); // vale na hora, sem esperar a próxima olhada (2 s)
                        if (id != null) SendJson(new { id, type = "audio-block" });
                        break;
                    case "audio-sources":
                        SendJson(new { id, type = "audio-sources", sources = AudioApps.Sources(selfPid) });
                        break;
                    case "mixer-apps":
                        SendJson(new { id, type = "mixer-apps", apps = mixer?.Apps() ?? new List<object>() });
                        break;
                    case "video-bitrate":
                    {
                        int kb = root.GetProperty("kbps").GetInt32();
                        bool lb = root.TryGetProperty("light", out var lbp) && lbp.ValueKind == JsonValueKind.True;
                        VideoCmd(null, "mudar o bitrate", () => (lb ? videoLight : video)?.SetBitrate(kb), quiet: true);
                        break;
                    }
                }
            }
            catch (Exception ex)
            {
                SendJson(new { id, type = "error", message = ex.Message });
            }
        }
        // stdin fechou: o app principal saiu
        mixer?.Dispose();
        clipMixer?.Dispose();
        // vídeo pela fila (se a placa travou, não espera para sempre: o processo sai assim mesmo)
        using var videoDone = new ManualResetEventSlim(false);
        if (VideoBusySecs() < VideoStuckSecs)
        {
            videoQueue.Add(("fechar", () => { try { videoLight?.Dispose(); videoLight = null; video?.Dispose(); video = null; } finally { videoDone.Set(); } }));
            videoDone.Wait(5000);
        }
    }
}

record AudioApp(int pid, string name, bool discord, string exe);

/// Volume de cada app no áudio transmitido (mixer de quem compartilha), pelo nome do .exe:
/// vale de novo quando o app é reaberto (pid novo). 1 = normal, 0 = mudo, até 2 = mais alto.
static class AudioGains
{
    public static readonly System.Collections.Concurrent.ConcurrentDictionary<string, float> ByExe = new(StringComparer.OrdinalIgnoreCase);
    public static float For(string exe) => exe.Length > 0 && ByExe.TryGetValue(exe, out var g) ? g : 1f;
}

/// Programas que a pessoa bloqueou no "Todo o som do PC" (nome do .exe): não são capturados. Diferente do volume 0 do
/// mixer, que só abaixa o que já foi capturado: aqui o som do programa nem chega ao app.
static class AudioBlock
{
    static volatile HashSet<string> exes = new(StringComparer.OrdinalIgnoreCase);
    public static HashSet<string> Exes => exes;
    public static void Set(JsonElement list)
    {
        var s = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (list.ValueKind == JsonValueKind.Array)
            foreach (var e in list.EnumerateArray())
                if (e.ValueKind == JsonValueKind.String && e.GetString() is { Length: > 0 } x) s.Add(x);
        exes = s; // troca de uma vez: a olhada em andamento usa a lista antiga ou a nova, nunca uma pela metade
    }
}

static class ProcTree
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32
    {
        public uint dwSize, cntUsage, th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID, cntThreads, th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

    public record Info(int Parent, string Exe);

    public static Dictionary<int, Info> Snapshot()
    {
        var map = new Dictionary<int, Info>();
        var snap = CreateToolhelp32Snapshot(0x2, 0);
        if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return map;
        try
        {
            var e = new PROCESSENTRY32 { dwSize = (uint)Marshal.SizeOf<PROCESSENTRY32>() };
            if (Process32FirstW(snap, ref e))
                do map[(int)e.th32ProcessID] = new Info((int)e.th32ParentProcessID, e.szExeFile.ToLowerInvariant());
                while (Process32NextW(snap, ref e));
        }
        finally { CloseHandle(snap); }
        return map;
    }

    /// Sobe na árvore enquanto o pai tiver o mesmo executável (ex.: chrome.exe -> chrome.exe raiz).
    public static int Root(int pid, Dictionary<int, Info> map)
    {
        var seen = new HashSet<int>();
        while (map.TryGetValue(pid, out var info) && seen.Add(pid)
               && info.Parent != 0 && map.TryGetValue(info.Parent, out var parent) && parent.Exe == info.Exe)
            pid = info.Parent;
        return pid;
    }

    public static IEnumerable<int> Ancestry(int pid, Dictionary<int, Info> map)
    {
        var seen = new HashSet<int>();
        while (pid != 0 && seen.Add(pid))
        {
            yield return pid;
            if (!map.TryGetValue(pid, out var info)) yield break;
            pid = info.Parent;
        }
    }

    public static bool IsDiscord(int pid, Dictionary<int, Info> map) =>
        Ancestry(pid, map).Any(p => map.TryGetValue(p, out var i) && i.Exe.StartsWith("discord"));

    /// Programas de microfone: tratam a voz e tocam num cabo virtual que o Discord usa como microfone (o AMP//MIX toca no
    /// "CABLE Input"). No "tudo exceto Discord" ele virava uma raiz capturada e a voz ia para a transmissão, atrasada, além
    /// do Discord (2026-12-12). Ficam de fora como o Discord. (O AMP roda em 2 processos AmplificadorMic.exe, o carregador
    /// do PyInstaller e o app; pela ancestralidade os dois contam.) O map guarda o exe em minúsculas.
    static readonly HashSet<string> VoiceApps = new(StringComparer.OrdinalIgnoreCase) { "amplificadormic.exe" };
    public static bool IsVoiceApp(int pid, Dictionary<int, Info> map) =>
        Ancestry(pid, map).Any(p => map.TryGetValue(p, out var i) && VoiceApps.Contains(i.Exe));

    /// O programa dono do som, para mostrar e bloquear pelo nome certo. Os feitos com WebView2 (WhatsApp, Teams...) tocam
    /// por um msedgewebview2.exe filho deles: bloquear "msedgewebview2.exe" calaria todos de uma vez.
    public static int Owner(int pid, Dictionary<int, Info> map)
    {
        int r = Root(pid, map);
        return map.TryGetValue(r, out var i) && i.Exe == "msedgewebview2.exe" && i.Parent != 0 && map.ContainsKey(i.Parent)
            ? Root(i.Parent, map) : r;
    }

    /// Bloqueado pela pessoa: o próprio programa (e os processos iguais dele), não tudo o que ele abriu. Bloquear a Steam
    /// não pode calar o jogo aberto por ela. (O Discord e o programa de microfone são pela árvore inteira.)
    public static bool IsChosen(int pid, HashSet<string> exes, Dictionary<int, Info> map) =>
        exes.Count > 0 && map.TryGetValue(pid, out var i)
        && (exes.Contains(i.Exe) || (map.TryGetValue(Owner(pid, map), out var o) && exes.Contains(o.Exe)));

    public static bool IsSelf(int pid, int selfPid, Dictionary<int, Info> map) =>
        selfPid != 0 && Ancestry(pid, map).Contains(selfPid);
}

static class AudioApps
{
    /// Raízes (pid) de todos os processos com sessão de áudio em qualquer saída ativa.
    /// Remove raízes que estão dentro da árvore de outra (ex.: jogo aberto pela Steam), senão o
    /// mesmo áudio seria capturado duas vezes.
    public static List<int> SessionRoots(Dictionary<int, ProcTree.Info> map, int selfPid = 0) =>
        SessionRootsFrom(SessionPids(map), map, selfPid);

    /// pid de cada sessão de áudio (fora os sons do sistema) em todas as saídas ativas.
    static List<int> SessionPids(Dictionary<int, ProcTree.Info> map)
    {
        var pids = new List<int>();
        using var en = new MMDeviceEnumerator();
        foreach (var dev in en.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active))
        {
            try
            {
                using var _ = dev; // (a cada 2 s durante a transmissão: sem soltar, os objetos do Windows se acumulavam até o .NET recolher)
                var mgr = dev.AudioSessionManager;
                mgr.RefreshSessions();
                var sessions = mgr.Sessions;
                for (int i = 0; i < sessions.Count; i++)
                {
                    using var s = sessions[i];
                    if (s.IsSystemSoundsSession) continue;
                    int pid = (int)s.GetProcessID;
                    if (pid != 0 && map.ContainsKey(pid)) pids.Add(pid);
                }
            }
            catch { /* dispositivo pode sumir durante a enumeração */ }
        }
        return pids;
    }

    /// Discord, programa de microfone (ver ProcTree.IsVoiceApp) ou este app: nunca capturados, nem uma árvore que os contenha.
    static bool Blocked(int p, int selfPid, Dictionary<int, ProcTree.Info> map) =>
        ProcTree.IsDiscord(p, map) || ProcTree.IsVoiceApp(p, map) || ProcTree.IsSelf(p, selfPid, map);

    /// (a lista de "Só: ...") Raízes das sessões, sem programa de microfone (capturar só ele seria capturar só a voz) e sem
    /// raízes que CONTÊM o Discord, um programa de microfone ou este app (ex.: explorer.exe com sessão de áudio teria todos
    /// os apps abertos pelo menu Iniciar como filhos; capturá-lo levaria a voz). O Discord continua na lista, marcado.
    static List<int> SessionRootsFrom(IEnumerable<int> sessionPids, Dictionary<int, ProcTree.Info> map, int selfPid)
    {
        var roots = sessionPids.Where(map.ContainsKey).Select(p => ProcTree.Root(p, map)).ToHashSet();
        var forbidden = map.Keys.Where(p => Blocked(p, selfPid, map)).ToList();
        roots.RemoveWhere(r => ProcTree.IsVoiceApp(r, map) ||
            (!ProcTree.IsDiscord(r, map) && forbidden.Any(f => f != r && ProcTree.Ancestry(f, map).Contains(r))));
        return roots.Where(r => !ProcTree.Ancestry(r, map).Skip(1).Any(roots.Contains)).ToList();
    }

    /// A árvore deste processo contém o Discord, um programa de microfone ou este app? (não pode ser capturada inteira)
    public static bool TreeHasForbidden(int pid, int selfPid)
    {
        var map = ProcTree.Snapshot();
        if (ProcTree.IsVoiceApp(pid, map)) return true;
        return map.Keys.Any(p => Blocked(p, selfPid, map) && ProcTree.Ancestry(p, map).Contains(pid))
            && !ProcTree.IsDiscord(pid, map);
    }

    public static bool IsVoiceApp(int pid) => ProcTree.IsVoiceApp(pid, ProcTree.Snapshot());

    /// Árvores que podem ser capturadas no modo "tudo exceto Discord":
    /// nunca uma árvore que contenha o Discord, um programa de microfone ou este app (ex.: explorer.exe com sessão de
    /// áudio tem quase tudo como filho). Depois remove as que estão dentro de outra já capturada.
    /// Os bloqueados pela pessoa (AudioBlock) também: a captura leva a árvore inteira, então quem ABRIU um bloqueado sai
    /// junto, e os outros filhos dele passam a ser capturados cada um por si.
    public static HashSet<int> CaptureRoots(Dictionary<int, ProcTree.Info> map, int selfPid) =>
        CaptureRootsFrom(SessionPids(map), map, selfPid, AudioBlock.Exes);

    static HashSet<int> CaptureRootsFrom(IEnumerable<int> sessionPids, Dictionary<int, ProcTree.Info> map, int selfPid, HashSet<string> chosen)
    {
        var roots = sessionPids.Where(map.ContainsKey).Select(p => ProcTree.Root(p, map)).ToHashSet();
        // processos proibidos (e todos os filhos deles)
        var forbidden = map.Keys.Where(p => Blocked(p, selfPid, map) || ProcTree.IsChosen(p, chosen, map)).ToHashSet();
        var safe = roots.Where(r => !forbidden.Contains(r) && !forbidden.Any(f => ProcTree.Ancestry(f, map).Contains(r))).ToHashSet();
        return safe.Where(r => !ProcTree.Ancestry(r, map).Skip(1).Any(safe.Contains)).ToHashSet();
    }

    /// O que a pessoa pode bloquear: cada programa com som aberto (exe = a chave guardada). never = já fica sempre de fora
    /// (Discord, programa de microfone); opened = não vai porque foi ele que abriu este bloqueado. Ao contrário da lista
    /// "Só: ...", mostra também quem foi aberto por outro (o jogo dentro da Steam).
    public static List<object> Sources(int selfPid)
    {
        var map = ProcTree.Snapshot();
        return SourcesFrom(SessionPids(map), map, selfPid, AudioBlock.Exes)
            .Select(s => (s.exe, name: FriendlyName(s.pid, map), s.never, opened: s.opened == 0 ? "" : FriendlyName(s.opened, map)))
            .OrderBy(s => s.name, StringComparer.OrdinalIgnoreCase)
            .Select(s => (object)new { s.exe, s.name, s.never, s.opened }).ToList();
    }

    static List<(string exe, int pid, bool never, int opened)> SourcesFrom(IEnumerable<int> sessionPids, Dictionary<int, ProcTree.Info> map, int selfPid, HashSet<string> chosen)
    {
        var res = new List<(string exe, int pid, bool never, int opened)>();
        var always = map.Keys.Where(p => Blocked(p, selfPid, map)).ToList();
        var picked = map.Keys.Where(p => ProcTree.IsChosen(p, chosen, map)).ToHashSet();
        foreach (var r in sessionPids.Where(map.ContainsKey).Select(p => ProcTree.Root(p, map)).Distinct())
        {
            if (ProcTree.IsSelf(r, selfPid, map)) continue;
            bool never = ProcTree.IsDiscord(r, map) || ProcTree.IsVoiceApp(r, map);
            // (o explorer.exe, pai de quase tudo, nunca é capturado: não há o que bloquear)
            if (!never && always.Any(f => ProcTree.Ancestry(f, map).Contains(r))) continue;
            int owner = ProcTree.Owner(r, map);
            int opened = never || picked.Contains(r) ? 0 : picked.FirstOrDefault(c => ProcTree.Ancestry(c, map).Contains(r));
            res.Add((map[owner].Exe, owner, never, opened == 0 ? 0 : ProcTree.Owner(opened, map)));
        }
        return res.GroupBy(s => s.exe).Select(g => g.First()).ToList();
    }

    /// Teste (AudioHelper.exe --selftest-audio-roots): árvores de mentira, sem som nenhum; imprime JSON.
    public static string SelfTestRoots()
    {
        // 4 explorer, 10/11 AMP (carregador e app, filhos do explorer), 20 jogo (filho do explorer), 30/31 Discord,
        // 40 Spotify (fora do explorer), 50 este app (Tela Amigos), 51 o AudioHelper dele
        var map = new Dictionary<int, ProcTree.Info>
        {
            [4] = new(1, "explorer.exe"), [10] = new(4, "amplificadormic.exe"), [11] = new(10, "amplificadormic.exe"),
            [20] = new(4, "jogo.exe"), [30] = new(1, "discord.exe"), [31] = new(30, "discord.exe"),
            [40] = new(1, "spotify.exe"), [50] = new(1, "tela amigos.exe"), [51] = new(50, "audiohelper.exe"),
        };
        // e o que a pessoa bloqueia: 60 Steam com dois jogos (61, 62), 70 WhatsApp que toca pelo WebView2 (71, 72) e
        // 80 outro programa com WebView2 (81)
        var map2 = new Dictionary<int, ProcTree.Info>(map)
        {
            [60] = new(4, "steam.exe"), [61] = new(60, "jogo1.exe"), [62] = new(60, "jogo2.exe"),
            [70] = new(4, "whatsapp.root.exe"), [71] = new(70, "msedgewebview2.exe"), [72] = new(71, "msedgewebview2.exe"),
            [80] = new(4, "outro.exe"), [81] = new(80, "msedgewebview2.exe"),
        };
        var sessions2 = new[] { 4, 11, 31, 40, 51, 60, 61, 62, 72, 81 };
        string Block(params string[] exes) => Names(CaptureRootsFrom(sessions2, map2, 50, new(exes, StringComparer.OrdinalIgnoreCase)));
        string List2(params string[] exes) => string.Join(",", SourcesFrom(sessions2, map2, 50, new(exes, StringComparer.OrdinalIgnoreCase))
            .Select(s => s.exe + (s.never ? "!" : "") + (s.opened != 0 ? ">" + map2[s.opened].Exe : "")));
        string Names(IEnumerable<int> pids) => string.Join(",", pids.OrderBy(p => p).Select(p => map2[p].Exe + ":" + p));
        var none = new HashSet<string>();
        var sessions = new[] { 4, 11, 20, 31, 40, 51 }; // o AMP toca no CABLE Input (sessão no app, pid 11)
        return System.Text.Json.JsonSerializer.Serialize(new
        {
            capture = Names(CaptureRootsFrom(sessions, map, 50, none)),
            list = Names(SessionRootsFrom(sessions, map, 50)),
            // o AMP fora do explorer (aberto pelo atalho de outro programa): também fora
            captureAmpAlone = Names(CaptureRootsFrom(new[] { 11, 40 }, new Dictionary<int, ProcTree.Info>(map) { [10] = new(1, "amplificadormic.exe") }, 50, none)),
            voice = new[] { 10, 11, 4, 20 }.Select(p => ProcTree.IsVoiceApp(p, map)),
            blockNone = Block(), blockSpotify = Block("Spotify.exe"), blockSteam = Block("steam.exe"),
            blockGame = Block("jogo1.exe"), blockWhats = Block("whatsapp.root.exe"),
            sources = List2(), sourcesGame = List2("jogo1.exe"),
        });
    }

    /// Saídas de som ativas (alto-falante, fone, canais virtuais do Sonar/Voicemeeter...).
    /// self = este app já tocou som nela (capturar essa saída mandaria os amigos de volta: eco)
    public static List<object> Devices(int selfPid)
    {
        var res = new List<object>();
        var map = ProcTree.Snapshot();
        using var en = new MMDeviceEnumerator();
        string defId = "";
        try { defId = en.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia).ID; } catch { }
        foreach (var dev in en.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active))
        {
            try
            {
                bool self = false;
                try
                {
                    var mgr = dev.AudioSessionManager;
                    mgr.RefreshSessions();
                    var ss = mgr.Sessions;
                    for (int i = 0; i < ss.Count; i++)
                    {
                        var s = ss[i];
                        if (s.IsSystemSoundsSession) continue;
                        int pid = (int)s.GetProcessID;
                        if (pid != 0 && map.ContainsKey(pid) && ProcTree.IsSelf(pid, selfPid, map)) self = true;
                    }
                }
                catch { }
                res.Add(new { id = dev.ID, name = dev.FriendlyName, isDefault = dev.ID == defId, self });
            }
            catch { /* dispositivo sumiu durante a enumeração */ }
        }
        return res;
    }

    public static List<AudioApp> List(int selfPid)
    {
        var map = ProcTree.Snapshot();
        var result = new List<AudioApp>();
        foreach (var pid in SessionRoots(map, selfPid))
        {
            if (ProcTree.IsSelf(pid, selfPid, map)) continue;
            result.Add(new AudioApp(pid, FriendlyName(pid, map), ProcTree.IsDiscord(pid, map), map.TryGetValue(pid, out var inf) ? inf.Exe : ""));
        }
        return result.OrderBy(a => a.name, StringComparer.OrdinalIgnoreCase).ToList();
    }

    static string FriendlyName(int pid, Dictionary<int, ProcTree.Info> map)
    {
        try
        {
            using var p = Process.GetProcessById(pid);
            var desc = p.MainModule?.FileVersionInfo.FileDescription;
            if (!string.IsNullOrWhiteSpace(desc)) return desc.Trim();
        }
        catch { }
        var exe = map.TryGetValue(pid, out var i) ? i.Exe : pid.ToString();
        return exe.EndsWith(".exe") ? exe[..^4] : exe;
    }
}

/// Captura de um processo (e filhos) via process loopback. Acumula amostras numa fila.
sealed class ProcessCapture : IDisposable
{
    public readonly int Pid;
    readonly ConcurrentQueue<short[]> chunks = new();
    int buffered; // amostras (intercaladas) na fila
    short[]? partial;
    int partialPos;
    volatile bool running = true;
    Thread? thread;
    public bool Primed;
    public int EmptyBlocks;
    public volatile bool Dead;

    public int Buffered => Volatile.Read(ref buffered);

    public readonly string Exe; // nome do .exe (volume do mixer)
    readonly string? deviceId;  // captura uma saída de som inteira (loopback do dispositivo)
    public ProcessCapture(int pid)
    {
        Pid = pid;
        try { using var p = Process.GetProcessById(pid); Exe = p.ProcessName + ".exe"; } catch { Exe = ""; }
    }
    public ProcessCapture(string deviceId)
    {
        Pid = -1;
        Exe = "";
        this.deviceId = deviceId;
    }

    public async Task StartAsync(ProcessLoopbackMode mode)
    {
        AudioClient client;
        if (deviceId != null)
        {
            using var en = new MMDeviceEnumerator();
            client = en.GetDevice(deviceId).AudioClient;
        }
        else client = await AudioClient.ActivateProcessLoopbackAsync((uint)Pid, mode);
        var ev = new AutoResetEvent(false);
        AudioCaptureClient cap;
        try
        {
            // o mixer pode ter sido encerrado enquanto a ativação acontecia: não liga nada
            if (!running) throw new OperationCanceledException();
            var fmt = new WaveFormat(Program.SampleRate, 16, Program.Channels);
            client.Initialize(AudioClientShareMode.Shared,
                AudioClientStreamFlags.Loopback | AudioClientStreamFlags.EventCallback | AudioClientStreamFlags.AutoConvertPcm,
                deviceId != null ? 2_000_000 : 200_000, 0, fmt, Guid.Empty); // saída inteira: buffer maior (o aviso por evento pode não vir)
            client.SetEventHandle(ev.SafeWaitHandle.DangerousGetHandle());
            cap = client.AudioCaptureClient;
            client.Start();
        }
        catch
        {
            try { client.Stop(); } catch { }
            try { client.Dispose(); } catch { }
            ev.Dispose();
            throw;
        }
        thread = new Thread(() =>
        {
            try
            {
                while (running)
                {
                    ev.WaitOne(deviceId != null ? 10 : 100);
                    while (running && cap.GetNextPacketSize() > 0)
                    {
                        var ptr = cap.GetBuffer(out int frames, out var flags);
                        var data = new short[frames * Program.Channels];
                        if ((flags & AudioClientBufferFlags.Silent) == 0)
                            Marshal.Copy(ptr, data, 0, data.Length);
                        cap.ReleaseBuffer(frames);
                        chunks.Enqueue(data);
                        Interlocked.Add(ref buffered, data.Length);
                    }
                }
            }
            catch { Dead = true; }
            finally
            {
                try { client.Stop(); } catch { }
                client.Dispose();
                ev.Dispose();
            }
        }) { IsBackground = true, Priority = ThreadPriority.AboveNormal, Name = $"cap-{Pid}" };
        thread.Start();
    }

    /// Soma até `count` amostras no buffer de mixagem. Retorna quantas foram lidas.
    public int MixInto(int[] mix, int count, int offset = 0, float gain = 1f)
    {
        int done = 0;
        while (done < count)
        {
            if (partial == null || partialPos >= partial.Length)
            {
                if (!chunks.TryDequeue(out partial)) { partial = null; break; }
                partialPos = 0;
            }
            int n = Math.Min(count - done, partial.Length - partialPos);
            if (gain == 1f) for (int i = 0; i < n; i++) mix[offset + done + i] += partial[partialPos + i];
            else for (int i = 0; i < n; i++) mix[offset + done + i] += (int)(partial[partialPos + i] * gain);
            partialPos += n;
            done += n;
        }
        Interlocked.Add(ref buffered, -done);
        return done;
    }

    public void Drop(int count)
    {
        var trash = new int[count];
        MixInto(trash, count);
    }

    public void Dispose()
    {
        running = false;
        thread?.Join(500);
    }
}

/// Mistura várias capturas e envia PCM em blocos de 10 ms.
/// Correção de relógio suave: quando sobra áudio, descarta 1 quadro a cada bloco (inaudível);
/// quando falta, toca o que tem e só "re-acumula" se ficar vazio por vários blocos seguidos.
sealed class Mixer : IDisposable
{
    const int BlockFrames = Program.SampleRate / 100;          // 10 ms
    const int BlockSamples = BlockFrames * Program.Channels;
    const int PrimeSamples = BlockSamples * 3;                 // começa com 30 ms em buffer
    const int HighSamples = BlockSamples * 6;                  // > 60 ms: acelera devagar
    const int MaxSamples = BlockSamples * 15;                  // > 150 ms: corta de uma vez (travada do PC)

    readonly int appPid;   // 0 = modo "tudo exceto Discord"
    readonly int selfPid;
    readonly Dictionary<int, ProcessCapture> captures = new();
    readonly object capLock = new();
    readonly List<Task> starting = new();               // ativações em andamento (esperadas no Dispose)
    readonly Dictionary<int, DateTime> failedUntil = new(); // pid que falhou: espera antes de tentar de novo
    readonly Dictionary<int, int> failCount = new();        // ...e quantas vezes seguidas
    volatile bool running = true;
    Thread? mixThread;
    Timer? scanTimer;
    readonly object scanLock = new(); // uma olhada por vez (a do relógio e a pedida pelo Rescan)

    readonly ProcessLoopbackMode captureMode;
    readonly byte packetType;
    readonly string? deviceId; // modo "uma saída de som" (Sonar/Voicemeeter: o canal do jogo)

    /// mode Include + appPid: só aquele app; appPid 0: tudo exceto Discord (várias capturas);
    /// mode Exclude + appPid: o PC inteiro menos aquela árvore (usado nos clipes, pacote tipo 4)
    public Mixer(int appPid, int selfPid, ProcessLoopbackMode mode = ProcessLoopbackMode.IncludeTargetProcessTree, byte packetType = 2, string? deviceId = null)
    {
        this.appPid = appPid; this.selfPid = selfPid; captureMode = mode; this.packetType = packetType; this.deviceId = deviceId;
    }

    void StartCapture(int pid) => StartCapture(new ProcessCapture(pid));
    void StartCapture(ProcessCapture cap)
    {
        var t = AddCapture(cap);
        lock (capLock) { starting.RemoveAll(x => x.IsCompleted); starting.Add(t); }
    }

    bool Transmission => packetType == 2; // (os clipes usam esta mesma classe, com o pacote 4: lá nada muda)

    public void Start()
    {
        if (deviceId != null) scanTimer = new Timer(_ => CheckDevice(), null, 0, 2000);
        else if (appPid != 0 && Transmission)
        {
            appTarget = appPid;
            appExe = ProcTree.Snapshot().TryGetValue(appPid, out var i) ? i.Exe : "";
            scanTimer = new Timer(_ => CheckApp(), null, 0, 2000);
        }
        else if (appPid != 0) StartCapture(appPid);
        else scanTimer = new Timer(_ => Scan(), null, 0, 2000);
        mixThread = new Thread(MixLoop) { IsBackground = true, Priority = ThreadPriority.Highest, Name = "mixer" };
        mixThread.Start();
    }

    /// a lista de bloqueados mudou: olha de novo já
    public void Rescan() { try { scanTimer?.Change(0, 2000); } catch (ObjectDisposedException) { } }

    // "Só: <programa>": religa se a captura cair e, se o programa for fechado e aberto de novo, segue o novo. Antes a captura era
    // ligada uma vez só: reabrir o jogo no meio da transmissão deixava os amigos sem som até transmitir de novo.
    int appTarget;
    string appExe = "";
    void CheckApp()
    {
        if (!Monitor.TryEnter(scanLock)) return;
        try
        {
            if (!running) return;
            var map = ProcTree.Snapshot();
            int pid = appTarget;
            if (appExe.Length > 0 && !(map.TryGetValue(pid, out var cur) && cur.Exe == appExe))
            {
                // o de antes fechou: o mesmo programa aberto de novo (de preferência o que já tem som)
                var again = map.Where(k => k.Value.Exe == appExe).Select(k => ProcTree.Root(k.Key, map)).Distinct().ToList();
                if (again.Count > 0)
                {
                    var withSound = AudioApps.SessionRoots(map, selfPid);
                    pid = again.FirstOrDefault(withSound.Contains, again[0]);
                }
            }
            ProcessCapture? old = null;
            bool need;
            lock (capLock)
            {
                if (captures.TryGetValue(appTarget, out var c) && (c.Dead || pid != appTarget)) { captures.Remove(appTarget); old = c; }
                appTarget = pid;
                need = !captures.ContainsKey(pid) && (map.ContainsKey(pid) || appExe.Length == 0)
                    && !(failedUntil.TryGetValue(pid, out var until) && until > DateTime.UtcNow);
            }
            old?.Dispose(); // fora da trava (espera a thread da captura)
            if (need) StartCapture(pid);
        }
        catch (Exception ex) { try { Program.SendJson(new { type = "warn", message = ex.Message }); } catch { } }
        finally { Monitor.Exit(scanLock); }
    }

    // (se a olhada anterior ainda não terminou, esta fica para a próxima: elas se empilhavam e a parada podia não esperar todas)
    void Scan()
    {
        if (!Monitor.TryEnter(scanLock)) return;
        try { ScanNow(); } finally { Monitor.Exit(scanLock); }
    }
    void ScanNow()
    {
        if (!running) return;
        try
        {
            var map = ProcTree.Snapshot();
            var wanted = AudioApps.CaptureRoots(map, selfPid);
            var gone = new List<ProcessCapture>();
            lock (capLock)
            {
                // sai quem morreu ou passou a fazer parte da árvore de outro capturado
                foreach (var pid in captures.Keys.ToList())
                    if (!map.ContainsKey(pid) || captures[pid].Dead || !wanted.Contains(pid))
                    {
                        gone.Add(captures[pid]);
                        captures.Remove(pid);
                    }
            }
            // fora do lock: Dispose espera a thread da captura e travaria a mistura
            foreach (var c in gone) c.Dispose();
            foreach (var pid in wanted)
            {
                bool has;
                lock (capLock) has = captures.ContainsKey(pid) || (failedUntil.TryGetValue(pid, out var until) && until > DateTime.UtcNow);
                if (!has) StartCapture(pid);
            }
        }
        catch (Exception ex) { try { Program.SendJson(new { type = "warn", message = ex.Message }); } catch { } }
    }

    // saída de som: liga e religa se cair (fone desconectado e conectado de novo, etc.)
    void CheckDevice()
    {
        if (!running) return;
        bool need;
        ProcessCapture? dead = null;
        lock (capLock)
        {
            if (captures.TryGetValue(-1, out var c) && c.Dead) { captures.Remove(-1); dead = c; }
            need = !captures.ContainsKey(-1) && !(failedUntil.TryGetValue(-1, out var until) && until > DateTime.UtcNow);
        }
        dead?.Dispose(); // fora da trava: o Dispose espera a thread da captura (travaria a mistura)
        if (need) StartCapture(new ProcessCapture(deviceId!));
    }

    async Task AddCapture(ProcessCapture cap)
    {
        int pid = cap.Pid;
        lock (capLock)
        {
            if (!running || captures.ContainsKey(pid)) return;
            captures[pid] = cap;
        }
        try
        {
            await cap.StartAsync(captureMode);
            bool stillWanted;
            lock (capLock) { stillWanted = running && captures.TryGetValue(pid, out var c) && c == cap; failCount.Remove(pid); }
            if (!stillWanted) cap.Dispose(); // o mixer foi encerrado enquanto iniciava
        }
        catch (OperationCanceledException) { cap.Dead = true; }
        catch (Exception ex)
        {
            cap.Dead = true;
            // tenta de novo em 2, 4, 8, 16 e depois a cada 30 s. (Era 30 s já na primeira falha, e uma falha é comum logo que o
            // programa abre: o som dele só entrava meio minuto depois)
            int fails;
            lock (capLock)
            {
                fails = failCount[pid] = failCount.GetValueOrDefault(pid) + 1;
                failedUntil[pid] = DateTime.UtcNow.AddSeconds(Math.Min(30, 1 << Math.Min(fails, 5)));
            }
            if (fails is 1 or 5) Program.SendJson(new { type = "warn", message = pid == -1 ? $"Falha ao capturar a saída de som escolhida: {ex.Message}" : $"Falha ao capturar o som de {(cap.Exe.Length > 0 ? cap.Exe : "?")} (pid {pid}): {ex.Message}" });
        }
    }

    // apps sendo capturados agora (para o mixer da interface)
    public List<object> Apps()
    {
        // Só a lista sai de dentro da trava: achar o nome de cada programa demora (abre o processo e
        // lê o .exe do disco), e a mistura do som pega essa mesma trava a cada 10 ms. Com o mixer
        // aberto na interface (pergunta a cada 3 s), o som transmitido podia falhar nesses instantes.
        (int Pid, string Exe)[] list;
        lock (capLock) list = captures.Values.Where(c => !c.Dead && c.Exe.Length > 0).Select(c => (c.Pid, c.Exe)).ToArray();
        return list.Select(c => (object)new { pid = c.Pid, exe = c.Exe, name = FriendlyName(c.Pid, c.Exe), gain = AudioGains.For(c.Exe) }).ToList();
    }

    static string FriendlyName(int pid, string exe)
    {
        try
        {
            using var p = Process.GetProcessById(pid);
            var desc = p.MainModule?.FileVersionInfo.FileDescription;
            if (!string.IsNullOrWhiteSpace(desc)) return desc.Trim();
        }
        catch { }
        return exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? exe[..^4] : exe;
    }

    void MixLoop()
    {
        var mix = new int[BlockSamples + Program.Channels];
        var outBytes = new byte[BlockSamples * 2];
        var sw = Stopwatch.StartNew();
        long blocksSent = 0;
        double gain = 1; // o limitador: vários programas altos ao mesmo tempo somam mais do que cabe e o som estalava
        if (Transmission) timeBeginPeriod(1); // Thread.Sleep(1) de verdade: sem isto (som sem a captura nativa) são ~15 ms e o som sai aos trancos
        try
        {
            while (running)
            {
                long due = sw.ElapsedTicks * 100 / Stopwatch.Frequency;
                if (blocksSent >= due) { Thread.Sleep(1); continue; }
                if (due - blocksSent > 10) blocksSent = due - 1; // atrasou demais (PC travou): pula

                Array.Clear(mix);
                ProcessCapture[] list;
                lock (capLock) list = captures.Values.ToArray();
                foreach (var c in list)
                {
                    int buf = c.Buffered;
                    if (!c.Primed)
                    {
                        if (buf < PrimeSamples) continue;
                        c.Primed = true;
                    }
                    if (buf > MaxSamples) c.Drop(buf - PrimeSamples);
                    else if (buf > HighSamples) c.Drop(Program.Channels); // descarta 1 quadro (~0,2%)
                    int got = c.MixInto(mix, BlockSamples, 0, AudioGains.For(c.Exe));
                    if (got == 0)
                    {
                        if (++c.EmptyBlocks >= 3) { c.Primed = false; c.EmptyBlocks = 0; } // parou de tocar
                    }
                    else c.EmptyBlocks = 0;
                }
                if (Transmission)
                {
                    int peak = 0;
                    for (int i = 0; i < BlockSamples; i++) peak = Math.Max(peak, Math.Abs(mix[i]));
                    double want = peak > 32000 ? 32000.0 / peak : 1;
                    if (want < 1 || gain < 1)
                    {
                        // abaixa em 1 ms, volta devagar (~0,2 s)
                        double next = want < gain ? want : Math.Min(want, gain + (1 - gain) * 0.05 + 0.0005);
                        int ramp = want < gain ? BlockFrames / 10 : BlockFrames;
                        for (int f = 0; f < BlockFrames; f++)
                        {
                            double g = f < ramp ? gain + (next - gain) * (f + 1) / ramp : next;
                            for (int c = 0; c < Program.Channels; c++) mix[f * Program.Channels + c] = (int)(mix[f * Program.Channels + c] * g);
                        }
                        gain = next;
                    }
                }
                for (int i = 0; i < BlockSamples; i++)
                {
                    int v = Math.Clamp(mix[i], short.MinValue, short.MaxValue);
                    outBytes[i * 2] = (byte)v;
                    outBytes[i * 2 + 1] = (byte)(v >> 8);
                }
                Program.Send(packetType, outBytes);
                blocksSent++;
            }
        }
        catch { /* encerrando */ }
        finally { if (Transmission) timeEndPeriod(1); }
    }
    [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
    [DllImport("winmm.dll")] static extern uint timeEndPeriod(uint ms);

    public void Dispose()
    {
        running = false;
        if (scanTimer != null)
        {
            // espera um Scan em andamento terminar. (Se ele passar dos 3 s, o aviso fica para trás: soltá-lo antes da hora derrubava
            // o auxiliar inteiro quando o relógio fosse usar)
            var done = new ManualResetEvent(false);
            if (!scanTimer.Dispose(done) || done.WaitOne(3000)) done.Dispose();
        }
        // ativações ainda em andamento terminam antes (senão ligariam a captura depois do fim)
        Task[] pend;
        lock (capLock) pend = starting.ToArray();
        try { Task.WaitAll(pend, 3000); } catch { }
        mixThread?.Join(500);
        List<ProcessCapture> all;
        lock (capLock) { all = captures.Values.ToList(); captures.Clear(); }
        foreach (var c in all) c.Dispose();
    }
}
