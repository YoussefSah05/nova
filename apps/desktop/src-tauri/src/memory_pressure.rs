//! The OS memory-pressure signal for the resource governor.
//!
//! macOS publishes the level the kernel acts on (the one that drives its
//! memory-pressure notifications) as `kern.memorystatus_vm_pressure_level`:
//! 1 normal, 2 warn, 4 critical. Polling it once a second is enough for work
//! units of a second or more, and needs no dispatch-source block FFI. Other
//! platforms report no level and the governor stays at `Normal`.

use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::model_runtime::ModelRuntimeManager;
use crate::resource_policy::MemoryPressure;

const POLL: Duration = Duration::from_secs(1);
/// While pressure lasts, idle models are swept again this often (a model
/// leased when it began, or loaded since, is idle later).
const SWEEP: Duration = Duration::from_secs(15);

/// The kernel's level as a [`MemoryPressure`]; unknown values are `Warn`, so
/// a level the app does not know never reads as all clear.
pub fn from_kernel_level(level: i32) -> MemoryPressure {
    match level {
        1 => MemoryPressure::Normal,
        4 => MemoryPressure::Critical,
        _ => MemoryPressure::Warn,
    }
}

#[cfg(target_os = "macos")]
fn read_kernel_level() -> Option<i32> {
    let name = c"kern.memorystatus_vm_pressure_level";
    let mut level: i32 = 0;
    let mut size = std::mem::size_of::<i32>();
    // SAFETY: `name` is NUL-terminated; `level` and `size` describe a valid
    // i32 buffer; no new value is written (null, 0).
    let status = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            (&mut level as *mut i32).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    (status == 0 && size == std::mem::size_of::<i32>()).then_some(level)
}

#[cfg(not(target_os = "macos"))]
fn read_kernel_level() -> Option<i32> {
    None
}

/// Follow the OS level for the app's lifetime, applying each change to the
/// runtime (admission tightens; idle models are unloaded at warn or worse).
pub fn spawn_monitor(runtime: Arc<ModelRuntimeManager>) {
    if read_kernel_level().is_none() {
        tracing::debug!("no OS memory-pressure signal; the budget stays fixed");
        return;
    }
    tauri::async_runtime::spawn(async move {
        let mut current = MemoryPressure::Normal;
        let mut last_sweep = Instant::now();
        loop {
            if let Some(level) = read_kernel_level() {
                let pressure = from_kernel_level(level);
                if pressure != current {
                    let evicted = runtime.apply_memory_pressure(pressure).await;
                    tracing::info!(
                        from = current.as_str(),
                        to = pressure.as_str(),
                        evicted,
                        "memory pressure changed"
                    );
                    current = pressure;
                    last_sweep = Instant::now();
                } else if pressure != MemoryPressure::Normal && last_sweep.elapsed() >= SWEEP {
                    let evicted = runtime.apply_memory_pressure(pressure).await;
                    if evicted > 0 {
                        tracing::info!(evicted, "memory pressure persists; idle models unloaded");
                    }
                    last_sweep = Instant::now();
                }
            }
            tokio::time::sleep(POLL).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kernel_levels_map_and_unknown_levels_are_not_normal() {
        assert_eq!(from_kernel_level(1), MemoryPressure::Normal);
        assert_eq!(from_kernel_level(2), MemoryPressure::Warn);
        assert_eq!(from_kernel_level(4), MemoryPressure::Critical);
        assert_eq!(from_kernel_level(0), MemoryPressure::Warn);
        assert_eq!(from_kernel_level(7), MemoryPressure::Warn);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_kernel_level_can_be_read() {
        let level = read_kernel_level().expect("macOS publishes the level");
        assert!([1, 2, 4].contains(&level), "unexpected level {level}");
    }
}
