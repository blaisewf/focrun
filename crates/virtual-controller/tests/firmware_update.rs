// SPDX-License-Identifier: GPL-3.0-or-later

use virtual_controller::{simulate_update, SimulationError, DEMO_CAN_ID};

#[test]
fn simulates_erase_sparse_chunks_and_verified_boot_on_a_forwarded_node() {
    let mut image = vec![0xff; 2500];
    image[..30].fill(0x55);
    image[1300..1400].fill(0x99);
    let result = simulate_update(&image, Some(DEMO_CAN_ID)).unwrap();
    assert_eq!(result.verified_bytes, image.len());
    assert_eq!(result.staging_bytes, image.len() + 6);
    assert_eq!(result.chunk_requests, 2);
    assert!(matches!(
        simulate_update(&image, Some(99)),
        Err(SimulationError::NoReply(_))
    ));
}

#[test]
fn simulator_verifies_a_compressed_staged_image() {
    let image = vec![0x31; 400_000];
    let result = simulate_update(&image, None).unwrap();
    assert_eq!(result.verified_bytes, image.len());
    assert!(result.staging_bytes < image.len());
}

#[test]
fn simulator_checks_the_full_erase_extent_for_a_raw_sector_boundary_image() {
    let image = vec![0x31; 128 * 1024];
    let result = simulate_update(&image, None).unwrap();
    assert_eq!(result.verified_bytes, image.len());
    assert_eq!(result.staging_bytes, image.len() + 6);
}
