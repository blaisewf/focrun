// SPDX-License-Identifier: GPL-3.0-or-later
// Drives the original Packet class directly. Upstream files are built unmodified.

#include "packet.h"

#include <QByteArray>
#include <chrono>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

QByteArray fromHex(const std::string &word) {
    return word == "_" ? QByteArray{} : QByteArray::fromHex(QByteArray::fromStdString(word));
}

void compare() {
    std::string line;
    while (std::getline(std::cin, line)) {
        Packet packet;
        std::istringstream input(line);
        std::string mode, word;
        input >> mode;
        if (mode == "E") {
            QObject::connect(&packet, &Packet::dataToSend, [](QByteArray &data) {
                std::cout << data.toHex().toStdString();
            });
            input >> word;
            packet.sendPacket(fromHex(word));
        } else {
            QObject::connect(&packet, &Packet::packetReceived, [](QByteArray &data) {
                std::cout << data.toHex().toStdString() << ',';
            });
            while (input >> word) {
                packet.processData(fromHex(word));
                std::cout << '|';
            }
        }
        std::cout << '\n';
    }
}

void benchmark(const std::string &operation, int length, int chunk, int count) {
    Packet packet;
    QByteArray payload, wire;
    quint64 check = 0;
    int seen = 0;
    for (int index = 0; index < length; ++index) {
        payload.append(static_cast<char>((index * 37 + 13) & 255));
    }
    auto capture = QObject::connect(&packet, &Packet::dataToSend, [&](QByteArray &frame) {
        wire = frame;
    });
    packet.sendPacket(payload);
    QObject::disconnect(capture);

    QObject::connect(&packet, &Packet::dataToSend, [&](QByteArray &frame) {
        check += frame.size() + static_cast<unsigned char>(frame.at(frame.size() - 2));
        ++seen;
    });
    QObject::connect(&packet, &Packet::packetReceived, [&](QByteArray &frame) {
        check += frame.size() + static_cast<unsigned char>(frame.front()) + static_cast<unsigned char>(frame.back());
        ++seen;
    });

    std::vector<QByteArray> chunks;
    if (operation == "decode") {
        for (qsizetype offset = 0; offset < wire.size(); offset += chunk) {
            chunks.push_back(QByteArray::fromRawData(wire.constData() + offset,
                qMin<qsizetype>(chunk, wire.size() - offset)));
        }
    }

    const auto start = std::chrono::steady_clock::now();
    for (int index = 0; index < count; ++index) {
        if (operation == "encode") {
            packet.sendPacket(payload);
        } else {
            for (const auto &part : chunks) {
                packet.processData(part);
            }
        }
    }
    const auto elapsed = std::chrono::steady_clock::now() - start;
    std::cout << std::chrono::duration_cast<std::chrono::nanoseconds>(elapsed).count()
              << ' ' << seen << ' ' << check << '\n';
}

int main(int argc, char **argv) {
    if (argc == 1) {
        compare();
    } else if (argc == 6 && std::string(argv[1]) == "bench") {
        benchmark(argv[2], std::stoi(argv[3]), std::stoi(argv[4]), std::stoi(argv[5]));
    } else {
        return 2;
    }
}
