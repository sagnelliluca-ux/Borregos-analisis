//! In-process observability for the System Control Center: activity log (memory ring buffer +
//! rotating file in the data folder), error list, and on-demand CPU/RAM sampling.
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

const RING: usize = 600;
const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;

pub struct Monitor {
    entries: Mutex<VecDeque<Value>>,
    file: Mutex<Option<(File, PathBuf)>>,
    sampler: Mutex<Sampler>,
    pub started_at: String,
}

static GLOBAL: OnceLock<Monitor> = OnceLock::new();

pub fn global() -> &'static Monitor {
    GLOBAL.get_or_init(|| Monitor {
        entries: Mutex::new(VecDeque::with_capacity(RING)),
        file: Mutex::new(None),
        sampler: Mutex::new(Sampler::default()),
        started_at: crate::db::now(),
    })
}

impl Monitor {
    pub fn set_log_file(&self, path: PathBuf) {
        if let Ok(meta) = std::fs::metadata(&path) {
            if meta.len() > MAX_LOG_BYTES { let _ = std::fs::rename(&path, path.with_extension("log.1")); }
        }
        if let Ok(f) = OpenOptions::new().create(true).append(true).open(&path) {
            *self.file.lock().unwrap_or_else(|e| e.into_inner()) = Some((f, path));
        }
    }

    fn push(&self, level: &str, source: &str, message: &str) {
        let at = crate::db::now();
        let entry = json!({ "at": at, "level": level, "source": source, "message": message });
        {
            let mut q = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            if q.len() == RING { q.pop_front(); }
            q.push_back(entry);
        }
        if let Some((f, _)) = self.file.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            let _ = writeln!(f, "{at} [{level}] {source}: {message}");
        }
        if cfg!(debug_assertions) || std::env::var_os("BP_LOG_STDOUT").is_some() {
            eprintln!("{at} [{level}] {source}: {message}");
        }
    }
    pub fn info(&self, source: &str, message: &str) { self.push("info", source, message) }
    pub fn warn(&self, source: &str, message: &str) { self.push("warn", source, message) }
    pub fn error(&self, source: &str, message: &str) { self.push("error", source, message) }

    pub fn recent(&self, level: Option<&str>, limit: usize) -> Vec<Value> {
        let q = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        q.iter().rev().filter(|e| level.map_or(true, |l| e["level"] == l)).take(limit).cloned().collect()
    }

    /// CPU% is measured since the previous call (the Control Center polls every 2 s), so nothing runs in the background.
    pub fn sample(&self) -> Value {
        let r = self.sampler.lock().unwrap_or_else(|e| e.into_inner()).sample();
        json!({
            "process": { "cpuPercent": round1(r.proc_cpu), "memoryBytes": r.proc_mem, "virtualMemoryBytes": r.proc_virt, "pid": std::process::id() },
            "system": { "cpuPercent": round1(r.sys_cpu), "cpuCount": r.cpus, "totalMemoryBytes": r.total_mem, "usedMemoryBytes": r.used_mem },
        })
    }
}

struct Reading { proc_cpu: f32, proc_mem: u64, proc_virt: u64, sys_cpu: f32, cpus: usize, total_mem: u64, used_mem: u64 }

#[cfg(windows)]
#[derive(Default)]
struct Sampler { last: Option<(u64, u64, u64, u64)> } // (wall 100ns, process cpu, system idle, system total)

#[cfg(windows)]
impl Sampler {
    fn sample(&mut self) -> Reading {
        use windows_sys::Win32::Foundation::FILETIME;
        use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
        use windows_sys::Win32::System::SystemInformation::{GetSystemInfo, GetSystemTimeAsFileTime, GlobalMemoryStatusEx, MEMORYSTATUSEX, SYSTEM_INFO};
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes, GetSystemTimes};
        let ft = |f: &FILETIME| ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64;
        let z = || FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
        unsafe {
            let (mut c, mut e, mut k, mut u) = (z(), z(), z(), z());
            GetProcessTimes(GetCurrentProcess(), &mut c, &mut e, &mut k, &mut u);
            let proc_t = ft(&k) + ft(&u);
            let (mut idle, mut sk, mut su) = (z(), z(), z());
            GetSystemTimes(&mut idle, &mut sk, &mut su);
            let (sys_idle, sys_total) = (ft(&idle), ft(&sk) + ft(&su)); // kernel time includes idle
            let mut now = z();
            GetSystemTimeAsFileTime(&mut now);
            let wall = ft(&now);
            let mut si: SYSTEM_INFO = std::mem::zeroed();
            GetSystemInfo(&mut si);
            let cpus = (si.dwNumberOfProcessors as usize).max(1);
            let (mut proc_cpu, mut sys_cpu) = (0.0f32, 0.0f32);
            if let Some((w0, p0, i0, t0)) = self.last {
                let dw = wall.saturating_sub(w0) as f32 * cpus as f32;
                if dw > 0.0 { proc_cpu = (proc_t.saturating_sub(p0) as f32 / dw * 100.0).min(100.0); }
                let dt = sys_total.saturating_sub(t0) as f32;
                if dt > 0.0 { sys_cpu = ((dt - sys_idle.saturating_sub(i0) as f32) / dt * 100.0).clamp(0.0, 100.0); }
            }
            self.last = Some((wall, proc_t, sys_idle, sys_total));
            let mut pmc: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
            pmc.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
            K32GetProcessMemoryInfo(GetCurrentProcess(), &mut pmc, pmc.cb);
            let mut ms: MEMORYSTATUSEX = std::mem::zeroed();
            ms.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
            GlobalMemoryStatusEx(&mut ms);
            Reading {
                proc_cpu, proc_mem: pmc.WorkingSetSize as u64, proc_virt: pmc.PagefileUsage as u64, sys_cpu, cpus,
                total_mem: ms.ullTotalPhys, used_mem: ms.ullTotalPhys.saturating_sub(ms.ullAvailPhys),
            }
        }
    }
}

#[cfg(not(windows))]
struct Sampler { sys: sysinfo::System, pid: sysinfo::Pid }
#[cfg(not(windows))]
impl Default for Sampler {
    fn default() -> Self { Self { sys: sysinfo::System::new(), pid: sysinfo::Pid::from_u32(std::process::id()) } }
}
#[cfg(not(windows))]
impl Sampler {
    fn sample(&mut self) -> Reading {
        use sysinfo::{ProcessRefreshKind, ProcessesToUpdate};
        let sys = &mut self.sys;
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[self.pid]), true, ProcessRefreshKind::nothing().with_cpu().with_memory());
        let cpus = sys.cpus().len().max(1);
        let (proc_cpu, proc_mem, proc_virt) = sys.process(self.pid).map(|p| (p.cpu_usage() / cpus as f32, p.memory(), p.virtual_memory())).unwrap_or((0.0, 0, 0));
        Reading { proc_cpu, proc_mem, proc_virt, sys_cpu: sys.global_cpu_usage(), cpus, total_mem: sys.total_memory(), used_mem: sys.used_memory() }
    }
}

fn round1(x: f32) -> f64 { ((x as f64) * 10.0).round() / 10.0 }
