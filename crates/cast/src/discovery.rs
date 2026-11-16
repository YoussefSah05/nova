//! Cast devices on the home network: `_googlecast._tcp` over mDNS.
//!
//! macOS asks for the Local Network permission the first time this runs
//! (`_googlecast._tcp` is listed in the app's `Info.plist`).

use std::collections::HashMap;
use std::net::IpAddr;

use mdns_sd::{ServiceDaemon, ServiceEvent};

use crate::CastError;

pub const SERVICE_TYPE: &str = "_googlecast._tcp.local.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CastDevice {
    /// The device's stable id (TXT `id`).
    pub id: String,
    /// The name the user gave it (TXT `fn`).
    pub name: String,
    /// TXT `md`, e.g. "Chromecast Ultra".
    pub model: Option<String>,
    pub ip: IpAddr,
    pub port: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeviceEvent {
    Found(CastDevice),
    /// The id of a device that went away.
    Lost(String),
}

/// A running mDNS browse. Dropping it stops browsing.
pub struct Discovery {
    daemon: ServiceDaemon,
    events: mdns_sd::Receiver<ServiceEvent>,
    /// mDNS instance name → device id, to report removals by id.
    known: HashMap<String, String>,
}

impl Discovery {
    pub fn browse() -> Result<Self, CastError> {
        let daemon = ServiceDaemon::new()?;
        let events = daemon.browse(SERVICE_TYPE)?;
        Ok(Self {
            daemon,
            events,
            known: HashMap::new(),
        })
    }

    /// The next device found or lost; `None` once browsing has stopped. A
    /// device can be reported found more than once (it re-announces), so
    /// keep devices by id.
    pub async fn next(&mut self) -> Option<DeviceEvent> {
        loop {
            match self.events.recv_async().await.ok()? {
                ServiceEvent::ServiceResolved(service) => {
                    let txt = |key: &str| service.get_property_val_str(key).map(str::to_string);
                    let addresses: Vec<IpAddr> =
                        service.addresses.iter().map(|a| a.to_ip_addr()).collect();
                    let ip = best_address(&addresses);
                    let Some(ip) = ip else { continue };
                    let Some(device) = device_from_txt(&txt, ip, service.port) else {
                        continue;
                    };
                    self.known
                        .insert(service.fullname.clone(), device.id.clone());
                    return Some(DeviceEvent::Found(device));
                }
                ServiceEvent::ServiceRemoved(_, fullname) => {
                    if let Some(id) = self.known.remove(&fullname) {
                        return Some(DeviceEvent::Lost(id));
                    }
                }
                _ => {}
            }
        }
    }
}

impl Drop for Discovery {
    fn drop(&mut self) {
        let _ = self.daemon.stop_browse(SERVICE_TYPE);
        let _ = self.daemon.shutdown();
    }
}

/// The address to reach a device at: an IPv4 address that isn't
/// link-local (169.254/16), lowest first so the choice is stable; else a
/// routable IPv6 one. Link-local IPv6 needs a zone the address lost.
pub(crate) fn best_address(addresses: &[IpAddr]) -> Option<IpAddr> {
    let mut v4: Vec<_> = addresses
        .iter()
        .filter_map(|ip| match ip {
            IpAddr::V4(v4) if !v4.is_link_local() && !v4.is_loopback() => Some(*v4),
            _ => None,
        })
        .collect();
    v4.sort();
    if let Some(v4) = v4.first() {
        return Some(IpAddr::V4(*v4));
    }
    let mut v6: Vec<_> = addresses
        .iter()
        .filter_map(|ip| match ip {
            IpAddr::V6(v6) if !v6.is_unicast_link_local() && !v6.is_loopback() => Some(*v6),
            _ => None,
        })
        .collect();
    v6.sort();
    v6.first().map(|v6| IpAddr::V6(*v6))
}

/// A device from its TXT record, or `None` when it has no id or can't
/// show video. `ca` is a capability bitmask; bit 0 is video output
/// (community-documented, not in Google's reference), so a device that
/// advertises `ca` without it (a speaker) is left out.
pub(crate) fn device_from_txt(
    txt: &dyn Fn(&str) -> Option<String>,
    ip: IpAddr,
    port: u16,
) -> Option<CastDevice> {
    let id = txt("id").filter(|id| !id.is_empty())?;
    if let Some(ca) = txt("ca").and_then(|ca| ca.parse::<u32>().ok()) {
        if ca & 1 == 0 {
            return None;
        }
    }
    let model = txt("md").filter(|m| !m.is_empty());
    let name = txt("fn")
        .filter(|n| !n.is_empty())
        .or_else(|| model.clone())
        .unwrap_or_else(|| "Cast device".to_string());
    Some(CastDevice {
        id,
        name,
        model,
        ip,
        port: if port == 0 { 8009 } else { port },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(pairs: &[(&str, &str)]) -> Option<CastDevice> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        device_from_txt(
            &|key| map.get(key).cloned(),
            "192.168.1.20".parse().unwrap(),
            8009,
        )
    }

    #[test]
    fn a_tv_is_listed_with_its_name_and_model() {
        let tv = device(&[
            ("id", "abc123"),
            ("fn", "Living Room TV"),
            ("md", "Chromecast"),
            ("ca", "201221"),
        ])
        .unwrap();
        assert_eq!(tv.name, "Living Room TV");
        assert_eq!(tv.model.as_deref(), Some("Chromecast"));
        assert_eq!(tv.port, 8009);
    }

    #[test]
    fn the_address_is_routable_and_stable() {
        let ips =
            |list: &[&str]| -> Vec<IpAddr> { list.iter().map(|s| s.parse().unwrap()).collect() };
        assert_eq!(
            best_address(&ips(&[
                "fe80::1",
                "169.254.3.4",
                "192.168.1.30",
                "192.168.1.20"
            ])),
            Some("192.168.1.20".parse().unwrap())
        );
        assert_eq!(
            best_address(&ips(&["fe80::1", "fd00::5"])),
            Some("fd00::5".parse().unwrap())
        );
        assert_eq!(best_address(&ips(&["fe80::1", "169.254.3.4"])), None);
    }

    #[test]
    fn speakers_and_anonymous_devices_are_left_out() {
        // 2052: audio out, no video out.
        assert!(device(&[("id", "s1"), ("fn", "Kitchen"), ("ca", "2052")]).is_none());
        assert!(device(&[("fn", "No id")]).is_none());
        let unnamed = device(&[("id", "x"), ("md", "Google TV Streamer")]).unwrap();
        assert_eq!(unnamed.name, "Google TV Streamer");
    }
}

/// Lists the Cast devices on this network for a few seconds. Opt-in: it
/// needs a network with devices (`cargo test -p nova-cast -- --ignored`).
#[cfg(test)]
mod on_this_network {
    use super::*;

    #[tokio::test]
    #[ignore]
    async fn lists_cast_devices() {
        let mut discovery = Discovery::browse().unwrap();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(6), async {
            while let Some(event) = discovery.next().await {
                println!("{event:?}");
            }
        })
        .await;
    }
}
