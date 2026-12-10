// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the original pinned heatshrink encoder with the original firmware settings.

#include "heatshrink_encoder.h"
#include <stdio.h>
#include <stdint.h>

int main(void) {
    static uint8_t input[700000];
    static uint8_t output[4096];
    static heatshrink_encoder encoder;
    size_t size = fread(input, 1, sizeof(input), stdin);
    size_t offset = 0;
    heatshrink_encoder_reset(&encoder);
    while (1) {
        size_t used = 0;
        if (offset < size) {
            HSE_sink_res sink = heatshrink_encoder_sink(&encoder, &input[offset], size - offset, &used);
            if (sink < 0) return 1;
            offset += used;
        }
        if (offset == size && heatshrink_encoder_finish(&encoder) == HSER_FINISH_DONE) return 0;
        size_t produced = 0;
        HSE_poll_res poll = heatshrink_encoder_poll(&encoder, output, sizeof(output), &produced);
        if (poll < 0 || fwrite(output, 1, produced, stdout) != produced) return 2;
    }
}
