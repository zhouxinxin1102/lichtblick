// SPDX-License-Identifier: MPL-2.0
//! Windows pagefile-backed slot. The writer owns the mapping until session exit.
use std::ffi::{CString, c_char, c_void};
type Handle = *mut c_void;
pub const CAPACITY: usize = 32 * 1024 * 1024;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CloseHandle(h: Handle) -> i32;
    fn MapViewOfFile(h: Handle, access: u32, high: u32, low: u32, size: usize) -> Handle;
    fn UnmapViewOfFile(view: Handle) -> i32;
    fn CreateFileMappingA(
        file: Handle,
        attrs: Handle,
        protect: u32,
        high: u32,
        low: u32,
        name: *const c_char,
    ) -> Handle;
    fn GetLastError() -> u32;
}

pub struct Mapping {
    handle: Handle,
    view: Handle,
}

impl Mapping {
    pub fn create(name: &str) -> Option<Self> {
        if !name.starts_with("Local\\lichtblick-") {
            return None;
        }
        let name = CString::new(name).ok()?;
        // SAFETY: INVALID_HANDLE_VALUE selects the pagefile, PAGE_READWRITE,
        // default process ACL. Reject existing objects before writing anything.
        unsafe {
            let handle = CreateFileMappingA(
                -1isize as Handle,
                std::ptr::null_mut(),
                4,
                0,
                CAPACITY as u32,
                name.as_ptr(),
            );
            if handle.is_null() {
                return None;
            }
            if GetLastError() == 183 {
                CloseHandle(handle);
                return None;
            }
            let view = MapViewOfFile(handle, 2, 0, 0, CAPACITY);
            if view.is_null() {
                CloseHandle(handle);
                return None;
            }
            Some(Self { handle, view })
        }
    }

    pub fn publish(
        &mut self,
        len: usize,
        write: impl FnOnce(&mut dyn std::io::Write) -> std::io::Result<()>,
    ) -> bool {
        if len > CAPACITY {
            return false;
        }
        // SAFETY: this process is the sole writer. The next request is the
        // read acknowledgement and the mapping lives for the full borrow.
        let mut bytes = unsafe { std::slice::from_raw_parts_mut(self.view.cast::<u8>(), len) };
        write(&mut bytes).is_ok() && bytes.is_empty()
    }
}
impl Drop for Mapping {
    fn drop(&mut self) {
        unsafe {
            UnmapViewOfFile(self.view);
            CloseHandle(self.handle);
        }
    }
}
