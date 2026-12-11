// SPDX-License-Identifier: GPL-3.0-or-later
// Test board and runtime inputs for the unmodified upstream COMM_FW_VERSION case.

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "firmware_identity_constants.h"

#define HW_NAME "ORACLE"
#define STM32_UUID_8 board_uuid

#ifdef ORACLE_BUILT_IN_UI
#define FW_NAME "fixture build"
#define HW_HAS_PHASE_FILTERS
#define QMLUI_SOURCE_HW
#define QMLUI_HW_FULLSCREEN
#define QMLUI_SOURCE_APP
#else
#define FW_NAME ""
#endif

static const uint8_t board_uuid[] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12};
static struct { bool pairing_done; } app_config;
#define app_get_configuration() (&app_config)

#if FW_VERSION_MAJOR >= 5
static int motor_thread;
static unsigned fw_version_sent_cnt;
#define mc_interface_get_motor_thread() motor_thread
#endif

#if FW_VERSION_MAJOR >= 6
static uint8_t nrf_flags;
#define conf_custom_cfg_num() (motor_thread == 2 ? 2 : 0)
#endif

#define CODE_IND_QML 0
#define flash_helper_code_data(slot) (motor_thread == 2)
#define flash_helper_code_flags(slot) 2
#define flash_helper_qmlui_data() (motor_thread == 2)
#define flash_helper_qmlui_flags() 2

#if FW_VERSION_MAJOR >= 8
#include "buffer.h"
#define main_calc_hw_crc() UINT32_C(0x89abcdef)
#endif

static void reply_func(const uint8_t *reply, int32_t len) {
    for (int32_t index = 0; index < len; index++) {
        printf("%02x", (unsigned)reply[index]);
    }
    puts("");
}

static void send_identity(uint8_t command) {
    switch (command) {
#include "firmware_identity_case.inc"
    }
}

int main(void) {
    for (int slot = 1; slot <= 2; slot++) {
        app_config.pairing_done = slot == 2;
#if FW_VERSION_MAJOR >= 5
        motor_thread = slot;
#endif
#if FW_VERSION_MAJOR >= 6
        nrf_flags = slot == 2 ? 0x81 : 0;
#endif
        send_identity(COMM_FW_VERSION);
    }
    return 0;
}
