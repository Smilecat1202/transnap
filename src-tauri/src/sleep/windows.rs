//! Windows sleep prevention. `SetThreadExecutionState` is per-thread, so a
//! dedicated worker thread owns the state and receives acquire/release
//! commands over a channel, staying alive for the whole session.

use std::sync::mpsc::{Sender, channel};
use std::thread::{self, JoinHandle};

use windows::Win32::System::Power::{
    ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED, SetThreadExecutionState,
};

use super::SleepMode;

enum Command {
    Acquire(SleepMode),
    Release,
    Shutdown,
}

pub(crate) struct PowerController {
    sender: Sender<Command>,
    handle: Option<JoinHandle<()>>,
}

impl PowerController {
    pub(crate) fn new() -> Self {
        let (sender, receiver) = channel();
        let handle = thread::spawn(move || {
            while let Ok(command) = receiver.recv() {
                match command {
                    Command::Acquire(mode) => {
                        let mut state = ES_CONTINUOUS | ES_SYSTEM_REQUIRED;
                        if mode == SleepMode::Display {
                            state |= ES_DISPLAY_REQUIRED;
                        }
                        unsafe {
                            SetThreadExecutionState(state);
                        }
                    }
                    Command::Release | Command::Shutdown => unsafe {
                        SetThreadExecutionState(ES_CONTINUOUS);
                    },
                }
                if matches!(command, Command::Shutdown) {
                    break;
                }
            }
        });
        Self {
            sender,
            handle: Some(handle),
        }
    }

    pub(crate) fn acquire(&self, mode: SleepMode) {
        let _ = self.sender.send(Command::Acquire(mode));
    }

    pub(crate) fn release(&self) {
        let _ = self.sender.send(Command::Release);
    }
}

impl Drop for PowerController {
    fn drop(&mut self) {
        let _ = self.sender.send(Command::Shutdown);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}
