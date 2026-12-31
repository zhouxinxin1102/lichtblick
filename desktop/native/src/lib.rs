// SPDX-License-Identifier: MPL-2.0
//! Small Node-API reader for Windows. Resolve the host exports at runtime so
//! Node and Electron use the same binary without an SDK or import library.
#![cfg(windows)]
use std::ffi::{c_char, c_void};
use std::ptr::null_mut;
type Ptr = *mut c_void;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetModuleHandleA(name: *const c_char) -> Ptr;
    fn GetProcAddress(module: Ptr, name: *const c_char) -> Ptr;
    fn OpenFileMappingA(access: u32, inherit: i32, name: *const c_char) -> Ptr;
    fn MapViewOfFile(h: Ptr, access: u32, high: u32, low: u32, len: usize) -> Ptr;
    fn UnmapViewOfFile(view: Ptr) -> i32;
    fn CloseHandle(h: Ptr) -> i32;
}

// Only resolve known, stable C ABI entry points in the current executable.
macro_rules! api {
    ($name:literal,$ty:ty) => {{
        let ptr = GetProcAddress(GetModuleHandleA(std::ptr::null()), $name.as_ptr());
        if ptr.is_null() {
            return null_mut();
        }
        std::mem::transmute::<Ptr, $ty>(ptr)
    }};
}

extern "C" fn read_slot(env: Ptr, info: Ptr) -> Ptr {
    // SAFETY: Node supplies env/info for this synchronous invocation. Validate
    // both arguments before mapping. No JS pointers survive this callback.
    unsafe {
        let args = api!(
            c"napi_get_cb_info",
            unsafe extern "C" fn(Ptr, Ptr, *mut usize, *mut Ptr, Ptr, Ptr) -> i32
        );
        let string = api!(
            c"napi_get_value_string_utf8",
            unsafe extern "C" fn(Ptr, Ptr, *mut c_char, usize, *mut usize) -> i32
        );
        let buffer = api!(
            c"napi_get_arraybuffer_info",
            unsafe extern "C" fn(Ptr, Ptr, *mut Ptr, *mut usize) -> i32
        );
        let mut values = [null_mut(); 2];
        let mut count = 2;
        let mut name = [0u8; 96];
        let mut n = 0;
        let mut dst = null_mut();
        let mut len = 0;
        if args(
            env,
            info,
            &mut count,
            values.as_mut_ptr(),
            null_mut(),
            null_mut(),
        ) != 0
            || count != 2
            || string(env, values[0], name.as_mut_ptr().cast(), name.len(), &mut n) != 0
            || n >= name.len() - 1
            || !name.starts_with(b"Local\\lichtblick-")
            || buffer(env, values[1], &mut dst, &mut len) != 0
            || dst.is_null()
            || !(4..=32 * 1024 * 1024).contains(&len)
        {
            return null_mut();
        }
        let h = OpenFileMappingA(4, 0, name.as_ptr().cast());
        if h.is_null() {
            return null_mut();
        }
        let view = MapViewOfFile(h, 4, 0, 0, len);
        CloseHandle(h);
        if view.is_null() {
            return null_mut();
        }
        // Electron V8 sandbox requires the destination to be V8-owned.
        std::ptr::copy_nonoverlapping(view.cast::<u8>(), dst.cast::<u8>(), len);
        UnmapViewOfFile(view);
        values[1]
    }
}

/// # Safety
/// Called only by Node's native module loader with a live Node-API environment.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_register_module_v1(env: Ptr, _exports: Ptr) -> Ptr {
    unsafe {
        let create = api!(
            c"napi_create_function",
            unsafe extern "C" fn(
                Ptr,
                *const c_char,
                usize,
                extern "C" fn(Ptr, Ptr) -> Ptr,
                Ptr,
                *mut Ptr,
            ) -> i32
        );
        let mut result = null_mut();
        if create(
            env,
            c"readSlot".as_ptr(),
            8,
            read_slot,
            null_mut(),
            &mut result,
        ) != 0
        {
            return null_mut();
        }
        result
    }
}
