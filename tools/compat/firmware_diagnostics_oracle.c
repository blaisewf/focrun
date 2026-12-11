// SPDX-License-Identifier: GPL-3.0-or-later
// Generate replies with the pinned firmware's buffer helpers.
#include "buffer.h"
#include <stdio.h>
#include <string.h>

static void emit(const uint8_t *reply, int length) {
    for (int i = 0; i < length; ++i) {
        printf("%02x", reply[i]);
    }
    puts("");
}

int main(void) {
    uint8_t reply[128] = {96};
    int32_t at = 1;
    buffer_append_float32(reply, 15.75f, 1e6f, &at);
    buffer_append_float32(reply, 16.5f, 1e6f, &at);
    buffer_append_float32(reply, -1.25f, 1e6f, &at);
    buffer_append_float32(reply, -1.5f, 1e6f, &at);
    buffer_append_float32(reply, 1.25f, 1e3f, &at);
    buffer_append_float32(reply, 3.5f, 1e3f, &at);
    reply[at++] = 2;
    buffer_append_float16(reply, 4.f, 1e3f, &at);
    buffer_append_float16(reply, 3.75f, 1e3f, &at);
    reply[at++] = 0;
    reply[at++] = 1;
    reply[at++] = 1;
    buffer_append_float16(reply, -1.25f, 1e2f, &at);
    buffer_append_float16(reply, 10.5f, 1e2f, &at);
    buffer_append_float16(reply, 8.25f, 1e2f, &at);
    buffer_append_float16(reply, 52.25f, 1e2f, &at);
    buffer_append_float16(reply, 12.5f, 1e2f, &at);
    emit(reply, at);

    buffer_append_float16(reply, 0.75f, 1e3f, &at);
    buffer_append_float16(reply, 0.875f, 1e3f, &at);
    reply[at++] = 7;
    buffer_append_float32_auto(reply, 1.5f, &at);
    buffer_append_float32_auto(reply, 2.75f, &at);
    buffer_append_float32_auto(reply, 3.125f, &at);
    buffer_append_float32_auto(reply, 4.25f, &at);
    buffer_append_float16(reply, 102500.f, 1e-1f, &at);
    reply[at++] = 2;
    memcpy(reply + at, "charging", 9);
    at += 9;
    reply[at++] = 0xaa;
    emit(reply, at);

    reply[0] = 65;
    at = 1;
    buffer_append_uint16(reply, 0x8131, &at);
    buffer_append_float32_auto(reply, -0.5f, &at);
    buffer_append_float32_auto(reply, 0.125f, &at);
    buffer_append_float32_auto(reply, 1.f, &at);
    buffer_append_float32_auto(reply, -2.75f, &at);
    buffer_append_float32_auto(reply, 0.25f, &at);
    emit(reply, at);
    reply[at++] = 7;
    emit(reply, at);

    reply[0] = 128;
    at = 1;
    buffer_append_uint32(reply, 0x040a, &at);
    buffer_append_float32_auto(reply, 12.25f, &at);
    buffer_append_float32_auto(reply, 480.5f, &at);
    buffer_append_float32_auto(reply, 15.125f, &at);
    emit(reply, at);

    reply[0] = 150;
    at = 1;
    buffer_append_uint32(reply, 0x03ff, &at);
    buffer_append_double64(reply, -37.5, 1e16, &at);
    buffer_append_double64(reply, 122.25, 1e16, &at);
    buffer_append_float32_auto(reply, -2.25f, &at);
    buffer_append_float32_auto(reply, 12.5f, &at);
    buffer_append_float32_auto(reply, 0.625f, &at);
    buffer_append_int32(reply, 60001001, &at);
    buffer_append_int16(reply, 2026, &at);
    reply[at++] = 10;
    reply[at++] = 17;
    buffer_append_float32_auto(reply, 0.25f, &at);
    emit(reply, at);

    reply[0] = 31;
    at = 1;
    buffer_append_int32(reply, -125000, &at);
    buffer_append_int32(reply, 1475000, &at);
    emit(reply, at);

    reply[0] = 32;
    at = 1;
    buffer_append_int32(reply, 125000, &at);
    buffer_append_int32(reply, 1375000, &at);
    buffer_append_int32(reply, 500000, &at);
    buffer_append_int32(reply, 2250000, &at);
    emit(reply, at);

    reply[0] = 33;
    at = 1;
    buffer_append_int32(reply, -562500, &at);
    emit(reply, at);

    // comm/commands.c, COMM_LISP_READ_CODE. A probe contains only the header.
    reply[0] = 130;
    at = 1;
    buffer_append_int32(reply, 5, &at);
    buffer_append_int32(reply, 0, &at);
    emit(reply, at);
    memcpy(reply + at, "\x00\xff\x02\x03\x80", 5);
    emit(reply, at + 5);
    at = 1;
    buffer_append_int32(reply, 0, &at);
    buffer_append_int32(reply, 0, &at);
    emit(reply, at);

    // Both QML readers return the Qt-compressed body without a flash header.
    const uint8_t qml[] = {
        0x00, 0x00, 0x00, 0x17, 0x78, 0x9c, 0xcb, 0xcc, 0x2d, 0xc8, 0x2f, 0x2a,
        0x51, 0x08, 0x2c, 0x09, 0x2c, 0xcd, 0x4c, 0xce, 0xe6, 0xf2, 0x2c, 0x49,
        0xcd, 0x55, 0xa8, 0xae, 0xe5, 0x02, 0x00, 0x68, 0x56, 0x08, 0x39
    };
    for (uint8_t command = 117; command <= 118; ++command) {
        reply[0] = command;
        at = 1;
        buffer_append_int32(reply, sizeof(qml), &at);
        buffer_append_int32(reply, 0, &at);
        emit(reply, at);
        memcpy(reply + at, qml, sizeof(qml));
        emit(reply, at + sizeof(qml));
    }
    return 0;
}
