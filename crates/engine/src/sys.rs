//! The few Linux calls the standard library has no safe version of.

use std::ffi::CString;
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, RawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::Command;

/// Milliseconds on CLOCK_MONOTONIC, the clock the desktop app's test channel stamps events with.
pub fn monotonic_ms() -> u64 {
    let mut time = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: `time` is a valid timespec for the call to fill in.
    unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut time) };
    time.tv_sec as u64 * 1000 + time.tv_nsec as u64 / 1_000_000
}

/// Waits until one of `fds` has something to read or has hung up, or the timeout passes. Returns
/// which are ready, in the same order. `None` waits for good.
pub fn wait_readable(fds: &[RawFd], timeout_ms: Option<u64>) -> io::Result<Vec<bool>> {
    let mut polled: Vec<libc::pollfd> = fds
        .iter()
        .map(|&fd| libc::pollfd {
            fd,
            events: libc::POLLIN,
            revents: 0,
        })
        .collect();
    let timeout = timeout_ms.map_or(-1, |ms| ms.min(i32::MAX as u64) as i32);
    // SAFETY: the pointer and length describe `polled`, which outlives the call.
    let ready = unsafe { libc::poll(polled.as_mut_ptr(), polled.len() as libc::nfds_t, timeout) };
    if ready < 0 {
        let err = io::Error::last_os_error();
        if err.kind() != io::ErrorKind::Interrupted {
            return Err(err);
        }
        return Ok(vec![false; fds.len()]);
    }
    Ok(polled.iter().map(|fd| fd.revents != 0).collect())
}

/// Reports changes in a directory: nodes appearing, vanishing, or getting new permissions (udev
/// grants access a moment after a node appears).
pub fn watch_dir(dir: &Path) -> io::Result<File> {
    let path = CString::new(dir.as_os_str().as_bytes())?;
    // SAFETY: inotify_init1 takes no pointers; the fd is checked, then owned by the File alone.
    let watch = unsafe {
        let fd = libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC);
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        File::from_raw_fd(fd)
    };
    let mask = libc::IN_CREATE
        | libc::IN_DELETE
        | libc::IN_ATTRIB
        | libc::IN_MOVED_TO
        | libc::IN_MOVED_FROM;
    // SAFETY: `path` is a NUL-terminated string that outlives the call.
    if unsafe { libc::inotify_add_watch(watch.as_raw_fd(), path.as_ptr(), mask) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(watch)
}

/// Has the kernel end this child when we end, however we end. Call it from a thread that lives as long as the
/// child should: the kernel goes by the thread that started it.
pub fn end_with_parent(command: &mut Command) {
    // SAFETY: prctl is async-signal-safe, and this one only sets a flag on the new process.
    unsafe {
        command.pre_exec(|| {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM as libc::c_ulong) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

/// `struct input_absinfo`.
#[repr(C)]
#[derive(Default)]
struct AbsInfo {
    value: i32,
    minimum: i32,
    maximum: i32,
    fuzz: i32,
    flat: i32,
    resolution: i32,
}

/// An axis's min and max, or `None` when the device has no such axis.
pub fn axis_range(device: &File, code: u16) -> Option<(i32, i32)> {
    // EVIOCGABS(code): _IOR('E', 0x40 + code, struct input_absinfo).
    let request = 0x8000_0000u32
        | (size_of::<AbsInfo>() as u32) << 16
        | (b'E' as u32) << 8
        | (0x40 + u32::from(code));
    let mut info = AbsInfo::default();
    // SAFETY: the request asks the kernel to fill one input_absinfo, which is what `info` is.
    let result = unsafe { libc::ioctl(device.as_raw_fd(), request as _, &mut info) };
    (result >= 0 && info.maximum > info.minimum).then_some((info.minimum, info.maximum))
}
