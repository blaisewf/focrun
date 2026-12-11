// SPDX-License-Identifier: GPL-3.0-or-later

#include <QFile>
#include <QSettings>
#include <QXmlStreamWriter>
#include <vector>

#include "lzokay.hpp"

static QByteArray sampleXml(const QString &root)
{
    QByteArray bytes;
    QXmlStreamWriter writer(&bytes);
    writer.setAutoFormatting(true);
    writer.writeStartDocument();
    writer.writeStartElement(root);
    writer.writeTextElement(QStringLiteral("ConfigVersion"), QStringLiteral("4"));
    writer.writeTextElement(QStringLiteral("fixture"), QStringLiteral("Motor & controller — Équipement"));
    writer.writeEndElement();
    writer.writeEndDocument();
    return bytes;
}

int main(int argc, char **argv)
{
    if (argc != 2) return 1;
    const QString folder = QString::fromLocal8Bit(argv[1]);
    QSettings settings(folder + "/legacy.conf", QSettings::IniFormat);
    settings.setValue("unrelated/password", "placeholder outside the backup array");
    settings.beginWriteArray("configurationBackups");
    for (int index = 0; index < 2; ++index) {
        settings.setArrayIndex(index);
        settings.setValue("uuid", index == 0 ? "000102030405060708090A0B" : "");
        settings.setValue("name", index == 0 ? QStringLiteral("@Garage, Équipement \\\t\"A\"") : QString());
        for (const QString &field : {QStringLiteral("mcconf"), QStringLiteral("appconf"), QStringLiteral("customconf")}) {
            if (index == 1 && field == "customconf") continue;
            const auto xml = sampleXml(field);
            std::vector<uint8_t> buffer(lzokay::compress_worst_size(xml.size()));
            std::size_t written = 0;
            if (lzokay::compress(reinterpret_cast<const uint8_t *>(xml.constData()), xml.size(), buffer.data(), buffer.size(), written)
                    != lzokay::EResult::Success) return 2;
            settings.setValue(field, QString::fromLatin1(QByteArray(reinterpret_cast<const char *>(buffer.data()), written).toBase64()));
            QFile reference(folder + '/' + field + ".xml");
            if (!reference.open(QIODevice::WriteOnly) || reference.write(xml) != xml.size()) return 3;
        }
    }
    settings.endArray();
    settings.sync();
    return settings.status() == QSettings::NoError ? 0 : 4;
}
