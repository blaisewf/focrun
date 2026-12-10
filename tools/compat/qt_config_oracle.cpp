// SPDX-License-Identifier: GPL-3.0-or-later
// Calls the pinned ConfigParams and VByteArray implementations directly.

#include "configparams.h"

#include <iostream>
#include <string>

int main() {
    std::string schemaPath, valuesPath;
    while (std::getline(std::cin, schemaPath) && std::getline(std::cin, valuesPath)) {
        ConfigParams schema;
        if (!schema.loadParamsXml(QString::fromStdString(schemaPath))) {
            return 3;
        }
        if (!valuesPath.empty() && !schema.loadXml(QString::fromStdString(valuesPath), "MCConfiguration")) {
            return 4;
        }
        VByteArray data;
        schema.serialize(data);
        std::cout << data.toHex().toStdString() << '\n';
    }
}
