//! What gamescope says is in front, from the lines `xprop -spy -root` prints.

/// The properties gamescope publishes on its root window.
pub const PROPERTIES: [&str; 3] = [
    "GAMESCOPE_FOCUSED_WINDOW",
    "GAMESCOPE_FOCUSED_APP",
    "GAMESCOPE_FOCUSABLE_WINDOWS",
];

/// Who owns the window in front.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Front {
    /// `None` for a window gamescope does not list, such as a game that is still opening.
    pub pid: Option<u32>,
    /// It can differ from the window's: with Steam's menu open it is Steam's UI, while the window and
    /// pid stay the owner's.
    pub app: Option<u32>,
}

/// One root window's properties, kept up to date line by line.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Root {
    window: Option<u32>,
    app: Option<u32>,
    /// A flat list of window, app id and pid.
    windows: Vec<u32>,
}

impl Root {
    /// Takes in one line. False when it changed nothing.
    pub fn line(&mut self, line: &str) -> bool {
        let line = line.trim();
        let Some(end) = line.find(['(', ':']) else {
            return false;
        };
        // "NAME(CARDINAL) = 1, 2, 3", or "NAME:  not found." for one that is missing or was removed.
        let values: Vec<u32> = line
            .split_once(" = ")
            .and_then(|(_, list)| list.split(',').map(|n| n.trim().parse().ok()).collect())
            .unwrap_or_default();
        let before = self.clone();
        // Zero is gamescope's "none".
        let one = values.first().copied().filter(|&value| value != 0);
        match &line[..end] {
            "GAMESCOPE_FOCUSED_WINDOW" => self.window = one,
            "GAMESCOPE_FOCUSED_APP" => self.app = one,
            "GAMESCOPE_FOCUSABLE_WINDOWS" => self.windows = values,
            _ => {}
        }
        *self != before
    }

    pub fn app(&self) -> Option<u32> {
        self.app
    }

    /// `None` when this root can't say: it isn't gamescope's, or nothing is focused.
    pub fn front(&self) -> Option<Front> {
        let window = self.window?;
        let (windows, _) = self.windows.as_chunks::<3>();
        if windows.is_empty() {
            return None;
        }
        let pid = windows
            .iter()
            .find(|[listed, _, _]| *listed == window)
            .map(|[_, _, pid]| *pid);
        Some(Front { pid, app: self.app })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root(lines: &[&str]) -> Root {
        let mut root = Root::default();
        for line in lines {
            root.line(line);
        }
        root
    }

    #[test]
    fn finds_who_owns_the_window_in_front() {
        let mut root = root(&[
            "GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 20",
            "GAMESCOPE_FOCUSED_APP(CARDINAL) = 70",
            "GAMESCOPE_FOCUSABLE_WINDOWS(CARDINAL) = 10, 3219050300, 100, 20, 70, 200",
        ]);
        let front = |pid, app| Some(Front { pid, app });
        assert_eq!(root.front(), front(Some(200), Some(70)));
        // Steam's menu moves the app and leaves the window.
        assert!(root.line("GAMESCOPE_FOCUSED_APP(CARDINAL) = 769"));
        assert_eq!(root.front(), front(Some(200), Some(769)));
        assert!(!root.line("GAMESCOPE_FOCUSED_APP(CARDINAL) = 769"));
        // A game that is still opening is not listed yet.
        root.line("GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 30");
        assert_eq!(root.front(), front(None, Some(769)));
    }

    #[test]
    fn says_nothing_when_gamescope_does_not() {
        let not_found = PROPERTIES.map(|name| format!("{name}:  not found."));
        assert_eq!(
            root(&not_found.each_ref().map(String::as_str)).front(),
            None
        );
        let list = "GAMESCOPE_FOCUSABLE_WINDOWS(CARDINAL) = 10, 5, 100";
        assert_eq!(root(&[list]).front(), None);
        let mut nothing = root(&[list, "GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 0"]);
        assert_eq!(nothing.front(), None);
        nothing.line("GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 10");
        assert!(nothing.front().is_some());
        nothing.line("GAMESCOPE_FOCUSED_WINDOW:  not found.");
        assert_eq!(nothing.front(), None);
        assert!(!nothing.line("xprop:  unable to open display"));
    }
}
