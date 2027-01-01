//! Darwin's sys/resource.h policies apply to the calling thread. Keep the
//! download prohibition scoped to observation, including races after statat.
use anyhow::{Context, Result};
use std::io;

const IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES: i32 = 3;
const IOPOL_SCOPE_THREAD: i32 = 1;
const IOPOL_MATERIALIZE_DATALESS_FILES_OFF: i32 = 1;

unsafe extern "C" {
    fn getiopolicy_np(kind: i32, scope: i32) -> i32;
    fn setiopolicy_np(kind: i32, scope: i32, policy: i32) -> i32;
}

fn set(policy: i32) -> io::Result<()> {
    // SAFETY: Darwin accepts these integer selectors and no pointers.
    if unsafe {
        setiopolicy_np(
            IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES,
            IOPOL_SCOPE_THREAD,
            policy,
        )
    } == -1
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) fn without_downloads() -> Result<impl Drop> {
    struct Restore(i32, std::marker::PhantomData<*const ()>);
    impl Drop for Restore {
        fn drop(&mut self) {
            if let Err(e) = set(self.0) {
                eprintln!("Could not restore thread download policy: {e}");
            }
        }
    }
    // SAFETY: Only queries the current thread with selectors from sys/resource.h.
    let previous = unsafe {
        getiopolicy_np(
            IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES,
            IOPOL_SCOPE_THREAD,
        )
    };
    if previous == -1 {
        return Err(io::Error::last_os_error()).context("reading thread download policy");
    }
    set(IOPOL_MATERIALIZE_DATALESS_FILES_OFF).context("disabling cloud downloads")?;
    Ok(Restore(previous, std::marker::PhantomData))
}
