// SPDX-License-Identifier: GPL-3.0-or-later
// Drives the original firmware packet implementation at its compiled payload limit.

extern "C" {
#include "packet.h"
}

#include <iomanip>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

std::vector<unsigned char> fromHex(const std::string &word) {
    std::vector<unsigned char> result;
    if (word != "_") {
        for (std::size_t offset = 0; offset < word.size(); offset += 2) {
            result.push_back(static_cast<unsigned char>(std::stoul(word.substr(offset, 2), nullptr, 16)));
        }
    }
    return result;
}

void printFrame(unsigned char *bytes, unsigned int length) {
    for (unsigned int offset = 0; offset < length; ++offset) {
        std::cout << std::hex << std::setfill('0') << std::setw(2) << unsigned(bytes[offset]);
    }
}

void printReceived(unsigned char *bytes, unsigned int length) {
    printFrame(bytes, length);
    std::cout << ',';
}

int main() {
    std::string line;
    while (std::getline(std::cin, line)) {
#ifdef PACKET_HANDLERS
        const int handler = 0;
#else
        PACKET_STATE_t state;
        auto *handler = &state;
#endif
        packet_init(printFrame, printReceived, handler);
        std::istringstream input(line);
        std::string mode, word;
        input >> mode;
        if (mode == "E") {
            input >> word;
            auto payload = fromHex(word);
            packet_send_packet(payload.data(), static_cast<unsigned int>(payload.size()), handler);
        } else {
            while (input >> word) {
                for (auto byte : fromHex(word)) {
                    packet_process_byte(byte, handler);
                }
                std::cout << '|';
            }
        }
        std::cout << '\n';
    }
}
