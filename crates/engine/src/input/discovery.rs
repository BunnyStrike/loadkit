//! Which input devices are controllers, and which of those to read.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::codes::*;
use super::mapping::Family;

/// Steam Input's virtual pad.
const STEAM_VIRTUAL: (&str, &str) = ("28de", "11ff");

/// A controller's event node, as sysfs describes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pad {
    pub path: String,
    pub name: String,
    /// Four lowercase hex digits.
    pub vendor: Option<String>,
    pub product: Option<String>,
    #[serde(default)]
    pub family: Family,
}

impl Pad {
    fn id(&self) -> Option<(&str, &str)> {
        Some((self.vendor.as_deref()?, self.product.as_deref()?))
    }

    pub fn is_steam_virtual(&self) -> bool {
        self.id() == Some(STEAM_VIRTUAL)
    }
}

/// The min and max of each axis, by code.
pub type Ranges = BTreeMap<u16, (i32, i32)>;

/// Every controller under `sysfs` (`/sys/class/input`), with nodes in `dev` (`/dev/input`).
pub fn scan(sysfs: &Path, dev: &Path) -> std::io::Result<Vec<Pad>> {
    let mut nodes: Vec<(u32, String)> = fs::read_dir(sysfs)?
        .filter_map(|entry| {
            let name = entry.ok()?.file_name().into_string().ok()?;
            Some((name.strip_prefix("event")?.parse().ok()?, name))
        })
        .collect();
    nodes.sort();
    Ok(nodes
        .iter()
        .filter_map(|(_, node)| describe(&sysfs.join(node).join("device"), dev, node))
        .collect())
}

/// `None` for anything that is not a controller, or that vanished while we were looking.
fn describe(device: &Path, dev: &Path, node: &str) -> Option<Pad> {
    let read = |rel: &str| {
        fs::read_to_string(device.join(rel))
            .ok()
            .map(|text| text.trim().to_string())
    };
    let name = read("name")?;
    // "Valve Software Steam Controller Puck" nodes are the dongle's raw endpoints. Steam owns them
    // and they never send us anything.
    if name.to_lowercase().contains("puck") {
        return None;
    }
    let keys = Bits::parse(&read("capabilities/key")?);
    let axes = Bits::parse(&read("capabilities/abs")?);
    if !is_controller(&keys, &axes) {
        return None;
    }
    let id = |which: &str| {
        read(which)
            .filter(|id| !id.is_empty())
            .map(|id| id.to_lowercase())
    };
    let (vendor, product) = (id("id/vendor"), id("id/product"));
    let family = Family::of(vendor.as_deref(), product.as_deref(), |code| keys.has(code));
    Some(Pad {
        path: dev.join(node).to_string_lossy().into_owned(),
        name,
        vendor,
        product,
        family,
    })
}

/// Judged by what a device can do, not by its name, so an unknown brand works and a DualSense's
/// touchpad and motion sensor nodes stay closed.
fn is_controller(keys: &Bits, axes: &Bits) -> bool {
    // Half a Joy-Con pair has no SOUTH button (left), or a stick on RX and RY and no d-pad (right).
    let buttons =
        keys.has(BTN_SOUTH) || keys.has(BTN_TRIGGER) || (keys.has(BTN_DPAD_UP) && keys.has(BTN_TL));
    let directions = (axes.has(ABS_X) && axes.has(ABS_Y))
        || (axes.has(ABS_RX) && axes.has(ABS_RY))
        || (axes.has(ABS_HAT0X) && axes.has(ABS_HAT0Y))
        || keys.has(BTN_DPAD_UP);
    buttons && directions
}

/// A sysfs capability bitmap: hex words of 64 bits, the highest first.
struct Bits(Vec<u64>);

impl Bits {
    fn parse(text: &str) -> Bits {
        Bits(
            text.split_whitespace()
                .rev()
                .map(|word| u64::from_str_radix(word, 16).unwrap_or(0))
                .collect(),
        )
    }

    fn has(&self, bit: u16) -> bool {
        self.0
            .get(usize::from(bit) / 64)
            .is_some_and(|word| word >> (bit % 64) & 1 == 1)
    }
}

/// The vendor and product of every pad in Steam's slot file.
///
/// When Steam Input wraps a pad it keeps the raw node and adds a virtual one carrying the same
/// presses through the user's Steam mapping. sysfs can't link the two, but the file named by
/// `SteamVirtualGamepadInfo` has a `[slot N]` with `VID=0x054c` and `PID=0x0ce6` for each wrapped pad.
pub fn parse_steam_slots(text: &str) -> BTreeSet<(String, String)> {
    let mut pads = BTreeSet::new();
    let (mut vendor, mut product) = (None, None);
    for line in text.lines().map(str::trim).chain(["[end]"]) {
        if line.starts_with('[') {
            if let (Some(vendor), Some(product)) = (vendor.take(), product.take()) {
                pads.insert((vendor, product));
            }
        } else if let Some((key, value)) = line.split_once('=') {
            let id = || {
                let value = value.trim().to_lowercase();
                let id = u16::from_str_radix(value.strip_prefix("0x")?, 16).ok()?;
                Some(format!("{id:04x}"))
            };
            match key.trim().to_ascii_uppercase().as_str() {
                "VID" => vendor = id(),
                "PID" => product = id(),
                _ => {}
            }
        }
    }
    pads
}

/// Drops the raw node of each pad Steam wraps, so one press is read once and means what the user's
/// Steam mapping says. With no virtual pad present nothing is dropped, so a stale slot file can't
/// leave a pad with no node at all.
pub fn choose(pads: Vec<Pad>, steam_slots: &str) -> Vec<Pad> {
    if !pads.iter().any(Pad::is_steam_virtual) {
        return pads;
    }
    let wrapped = parse_steam_slots(steam_slots);
    pads.into_iter()
        .filter(|pad| {
            pad.is_steam_virtual()
                || !pad
                    .id()
                    .is_some_and(|(v, p)| wrapped.contains(&(v.to_string(), p.to_string())))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pad(vendor: &str, product: &str) -> Pad {
        Pad {
            path: format!("/dev/input/{vendor}"),
            name: "pad".into(),
            vendor: Some(vendor.into()),
            product: Some(product.into()),
            family: Family::Xbox,
        }
    }

    const SLOTS: &str = "[slot 0]\nname=PS5 Controller\nVID=0x054C\nPID=0x0ce6\n\n[slot 1]\nVID=0x45e\nPID=0x028e\n";

    #[test]
    fn reads_every_steam_slot() {
        let slots = parse_steam_slots(SLOTS);
        assert_eq!(
            slots,
            [("045e", "028e"), ("054c", "0ce6")]
                .map(|(v, p)| (v.into(), p.into()))
                .into()
        );
        assert!(parse_steam_slots("").is_empty());
        assert!(
            parse_steam_slots("[slot 0]\nname=x\nVID=0x054c\n[slot 1]\nPID=0x0ce6\n").is_empty()
        );
    }

    #[test]
    fn a_wrapped_pad_is_read_through_steam_only() {
        let (raw, steam, other) = (
            pad("054c", "0ce6"),
            pad("28de", "11ff"),
            pad("1234", "5678"),
        );
        assert_eq!(
            choose(vec![raw.clone(), steam.clone(), other.clone()], SLOTS),
            [steam.clone(), other]
        );
        // A stale file and no virtual pad: the raw node is all there is.
        assert_eq!(choose(vec![raw.clone()], SLOTS), vec![raw.clone()]);
        assert_eq!(choose(vec![raw.clone(), steam.clone()], ""), [raw, steam]);
    }

    /// Capability bitmaps as sysfs prints them.
    fn bits(codes: &[u16]) -> Bits {
        let mut words = [0u64; 12];
        for &code in codes {
            words[usize::from(code) / 64] |= 1 << (code % 64);
        }
        let text: Vec<String> = words.iter().rev().map(|word| format!("{word:x}")).collect();
        Bits::parse(&text.join(" "))
    }

    #[test]
    fn tells_controllers_from_everything_else() {
        assert!(is_controller(
            &bits(&[BTN_SOUTH, BTN_START]),
            &bits(&[ABS_X, ABS_Y])
        ));
        assert!(is_controller(
            &bits(&[BTN_TRIGGER]),
            &bits(&[ABS_HAT0X, ABS_HAT0Y])
        ));
        assert!(is_controller(&bits(&[BTN_SOUTH, BTN_DPAD_UP]), &bits(&[])));
        // The left and right Joy-Con on their own.
        assert!(is_controller(
            &bits(&[BTN_DPAD_UP, BTN_TL, BTN_TL2]),
            &bits(&[ABS_X, ABS_Y])
        ));
        assert!(is_controller(
            &bits(&[BTN_SOUTH, BTN_EAST]),
            &bits(&[ABS_RX, ABS_RY])
        ));
        // A keyboard, a DualSense's motion sensors, its touchpad (BTN_LEFT, BTN_TOUCH).
        assert!(!is_controller(&bits(&[30, 48]), &bits(&[])));
        assert!(!is_controller(&bits(&[]), &bits(&[ABS_X, ABS_Y, ABS_Z])));
        assert!(!is_controller(
            &bits(&[0x110, 0x14a]),
            &bits(&[ABS_X, ABS_Y])
        ));
    }

    #[test]
    fn picks_the_family_by_id_and_buttons() {
        let family = |vendor, product, codes: &[u16]| {
            Family::of(Some(vendor), Some(product), |code| codes.contains(&code))
        };
        let full = [BTN_SOUTH, BTN_EAST, BTN_NORTH, BTN_WEST];
        assert_eq!(family("1234", "5678", &[BTN_TRIGGER]), Family::Generic);
        assert_eq!(family("054c", "0ce6", &full), Family::PlayStation);
        assert_eq!(family("057e", "2009", &full), Family::Nintendo);
        assert_eq!(family("057e", "2019", &full), Family::Xbox); // N64
        assert_eq!(family("057e", "2007", &[BTN_SOUTH, BTN_EAST]), Family::Xbox); // NES
        assert_eq!(
            family("057e", "2006", &[BTN_DPAD_UP, BTN_TL]),
            Family::Nintendo
        );
        assert_eq!(family("2dc8", "310a", &full), Family::Xbox);
    }
}
