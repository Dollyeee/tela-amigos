using System.Runtime.InteropServices;

// "Uso do PC" (lateral da sala): quanto o app e a transmissão estão usando de processador, memória e placa de vídeo, e o
// PC inteiro para comparar. Os números são os do Gerenciador de Tarefas: placa = o motor mais ocupado dela (3D, codificar,
// decodificar...), memória = a que é só do processo. Só mede quando a página pede (a cada poucos segundos, com a seção
// aberta e a janela à vista) e larga os contadores do Windows quando ela para de pedir.
static unsafe class Usage
{
    [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhOpenQueryW(string? source, IntPtr user, out IntPtr query);
    [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhAddEnglishCounterW(IntPtr query, string path, IntPtr user, out IntPtr counter);
    [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
    [DllImport("pdh.dll")] static extern uint PdhCloseQuery(IntPtr query);
    [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint size, out uint count, IntPtr items);
    [StructLayout(LayoutKind.Sequential)] struct Item { public char* Name; public uint Status; public double Value; } // PDH_FMT_COUNTERVALUE_ITEM_W (x64)
    const uint PDH_FMT_DOUBLE = 0x200, PDH_FMT_NOCAP100 = 0x8000, PDH_MORE_DATA = 0x800007D2;

    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref MemStatus m);
    [DllImport("psapi.dll")] static extern bool GetProcessMemoryInfo(IntPtr h, ref MemCounters c, uint size);
    [StructLayout(LayoutKind.Sequential)] struct MemStatus { public uint Length, Load; public ulong TotalPhys, AvailPhys, TotalPage, AvailPage, TotalVirtual, AvailVirtual, AvailExtended; }
    [StructLayout(LayoutKind.Sequential)] struct MemCounters // PROCESS_MEMORY_COUNTERS_EX2
    {
        public uint Size, Faults; public nuint PeakWorkingSet, WorkingSet, A, B, C, D, PageFile, PeakPageFile, Private, PrivateWorkingSet; public ulong SharedCommit;
    }
    const uint QUERY_LIMITED = 0x1000;

    static readonly object gate = new();
    static IntPtr query, engines, procMem, cardMem;
    static bool failed;                 // este Windows não tem os contadores da placa: só processador e memória
    static long askedAt;                // último pedido (TickCount64), para largar os contadores
    static Timer? idle;
    static readonly Dictionary<int, (long Created, long Busy)> cpuBefore = new();
    static long sysIdle, sysBusy;
    static bool primed;                 // já há uma leitura anterior (os números de "por segundo" precisam de duas)


    /// Uma leitura. `app` = processos do app (o auxiliar, que captura e codifica, entra na conta da transmissão).
    public static object Read(HashSet<int> app)
    {
        lock (gate)
        {
            askedAt = Environment.TickCount64;
            idle ??= new Timer(_ => { lock (gate) if (Environment.TickCount64 - askedAt > 12000) Close(); }, null, 5000, 5000);
            int self = Environment.ProcessId;
            app.Remove(self);

            // ---- processador e memória
            GetSystemTimes(out long si, out long sk, out long su); // (o tempo do kernel já inclui o parado)
            long dIdle = si - sysIdle, dAll = sk + su - sysBusy;
            sysIdle = si; sysBusy = sk + su;
            bool rate = primed && dAll > 0;
            var seen = new HashSet<int>();
            (double Cpu, double Ram) Procs(IEnumerable<int> pids)
            {
                double cpu = 0, ram = 0;
                foreach (int pid in pids)
                {
                    var h = OpenProcess(QUERY_LIMITED, false, pid);
                    if (h == IntPtr.Zero) continue;
                    try
                    {
                        if (GetProcessTimes(h, out long created, out _, out long k, out long u))
                        {
                            seen.Add(pid);
                            if (rate && cpuBefore.TryGetValue(pid, out var b) && b.Created == created) cpu += k + u - b.Busy;
                            cpuBefore[pid] = (created, k + u);
                        }
                        var m = new MemCounters();
                        uint full = (uint)sizeof(MemCounters), old = full - (uint)sizeof(nuint) - sizeof(ulong); // sem os 2 últimos campos (Windows antigo)
                        if (GetProcessMemoryInfo(h, ref m, m.Size = full)) ram += m.PrivateWorkingSet;
                        else if (GetProcessMemoryInfo(h, ref m, m.Size = old)) ram += Math.Min(m.Private, m.WorkingSet);
                    }
                    finally { CloseHandle(h); }
                }
                return (rate ? 100 * cpu / dAll : 0, ram);
            }
            var a = Procs(app);
            var l = Procs(new[] { self });
            foreach (int gone in cpuBefore.Keys.Where((p) => !seen.Contains(p)).ToList()) cpuBefore.Remove(gone);
            var ms = new MemStatus { Length = (uint)sizeof(MemStatus) };
            GlobalMemoryStatusEx(ref ms);

            // ---- placa de vídeo
            bool gpu = Open() && PdhCollectQueryData(query) == 0;
            bool gpuRate = gpu && primed;
            double aGpu = 0, lGpu = 0, allGpu = 0, aMem = 0, lMem = 0, used = 0;
            var card = gpu ? Card() : default;
            if (gpuRate)
            {
                // cada motor (luid + número) soma os processos; o uso é o do motor mais ocupado
                Dictionary<string, double> ea = new(), el = new(), ee = new();
                Each(engines, (name, v) =>
                {
                    if (v <= 0 || !Pid(name, out int pid, out string rest)) return;
                    ee[rest] = ee.GetValueOrDefault(rest) + v;
                    if (pid == self) el[rest] = el.GetValueOrDefault(rest) + v;
                    else if (app.Contains(pid)) ea[rest] = ea.GetValueOrDefault(rest) + v;
                });
                static double Top(Dictionary<string, double> d) => d.Count == 0 ? 0 : Math.Min(100, d.Values.Max());
                aGpu = Top(ea); lGpu = Top(el); allGpu = Top(ee);
            }
            if (gpu)
            {
                Each(procMem, (name, v) =>
                {
                    if (!Pid(name, out int pid, out _)) return;
                    if (pid == self) lMem += v; else if (app.Contains(pid)) aMem += v;
                });
                Each(cardMem, (name, v) => { if (card.Tag != null && name.StartsWith(card.Tag, StringComparison.OrdinalIgnoreCase)) used += v; });
            }
            bool was = primed;
            primed = true;
            const double MB = 1048576;
            object Row(double cpu, double ram, double g, double vram) => new
            {
                cpu = was ? Math.Round(cpu, 1) : (double?)null, ram = Math.Round(ram / MB),
                gpu = gpuRate ? Math.Round(g, 1) : (double?)null, vram = gpu ? Math.Round(vram / MB) : (double?)null,
            };
            return new
            {
                app = Row(a.Cpu, a.Ram, aGpu, aMem),
                live = Row(l.Cpu, l.Ram, lGpu, lMem),
                pc = Row(rate ? 100.0 * (dAll - dIdle) / dAll : 0, ms.TotalPhys - ms.AvailPhys, allGpu, used),
                ramTotal = Math.Round(ms.TotalPhys / MB),
                vramTotal = Math.Round(card.Vram / MB),
                card = card.Name ?? "",
            };
        }
    }

    // a placa principal: a de mais memória própria (num notebook, a dedicada)
    static (string? Tag, string? Name, double Vram) cardCache;
    static (string? Tag, string? Name, double Vram) Card()
    {
        if (cardCache.Tag != null) return cardCache;
        try
        {
            var (luid, name, vram) = VideoStreamer.MainCard();
            if (name != null) cardCache = ($"luid_0x{(uint)(luid >> 32):x8}_0x{(uint)luid:x8}", name, vram);
        }
        catch { }
        return cardCache;
    }

    static bool Open()
    {
        if (query != IntPtr.Zero) return true;
        if (failed) return false;
        if (PdhOpenQueryW(null, IntPtr.Zero, out query) != 0) { query = IntPtr.Zero; failed = true; return false; }
        if (PdhAddEnglishCounterW(query, @"\GPU Engine(*)\Utilization Percentage", IntPtr.Zero, out engines) != 0
            || PdhAddEnglishCounterW(query, @"\GPU Process Memory(*)\Dedicated Usage", IntPtr.Zero, out procMem) != 0
            || PdhAddEnglishCounterW(query, @"\GPU Adapter Memory(*)\Dedicated Usage", IntPtr.Zero, out cardMem) != 0)
        {
            Close();
            failed = true;
            return false;
        }
        primed = false;
        return true;
    }

    static void Close()
    {
        if (query != IntPtr.Zero) PdhCloseQuery(query);
        query = IntPtr.Zero;
        primed = false;
        cpuBefore.Clear();
        idle?.Dispose(); idle = null;
    }

    delegate void OnItem(string name, double value);
    static void Each(IntPtr counter, OnItem f)
    {
        uint size = 0;
        if (PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE | PDH_FMT_NOCAP100, ref size, out _, IntPtr.Zero) != PDH_MORE_DATA || size == 0) return;
        var buf = Marshal.AllocHGlobal((int)size);
        try
        {
            if (PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE | PDH_FMT_NOCAP100, ref size, out uint n, buf) != 0) return;
            var it = (Item*)buf;
            for (uint i = 0; i < n; i++) if (it[i].Status <= 1) f(new string(it[i].Name), it[i].Value); // 0 e 1 = leitura válida
        }
        finally { Marshal.FreeHGlobal(buf); }
    }

    // "pid_1234_luid_0x..._phys_0_eng_3_engtype_3D" -> 1234 e o resto
    static bool Pid(string name, out int pid, out string rest)
    {
        pid = 0; rest = "";
        if (!name.StartsWith("pid_", StringComparison.Ordinal)) return false;
        int e = name.IndexOf('_', 4);
        if (e < 0 || !int.TryParse(name.AsSpan(4, e - 4), out pid)) return false;
        rest = name[(e + 1)..];
        return true;
    }
}
