// SPDX-License-Identifier: GPL-3.0-or-later

#include <QFile>
#include <QFileInfo>
#include <QGuiApplication>
#include <QJSEngine>
#include <QJsonDocument>
#include <QJsonObject>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QUrl>

#include <iostream>
#include <memory>

class FirmwareIdentity : public QObject {
    Q_OBJECT
    Q_PROPERTY(int major MEMBER major)
    Q_PROPERTY(int minor MEMBER minor)
    Q_PROPERTY(QString hw MEMBER hw)
    Q_PROPERTY(QString fwName MEMBER fwName)
    Q_PROPERTY(QByteArray uuid MEMBER uuid)
    Q_PROPERTY(bool isPaired MEMBER paired)
    Q_PROPERTY(int isTestFw MEMBER testBuild)
    Q_PROPERTY(int hwType MEMBER hwType)
    Q_PROPERTY(int customConfigNum MEMBER customConfigs)
    Q_PROPERTY(bool hasQmlHw MEMBER hasQmlHw)
    Q_PROPERTY(bool qmlHwFullscreen MEMBER qmlHwFullscreen)
    Q_PROPERTY(bool hasQmlApp MEMBER hasQmlApp)
    Q_PROPERTY(bool qmlAppFullscreen MEMBER qmlAppFullscreen)
    Q_PROPERTY(bool nrfNameSupported MEMBER nrfNameSupported)
    Q_PROPERTY(bool nrfPinSupported MEMBER nrfPinSupported)
    Q_PROPERTY(quint32 hwConfCrc MEMBER hwConfCrc)
    Q_PROPERTY(int lbmBcVersion MEMBER lbmBcVersion)

public:
    explicit FirmwareIdentity(const QJsonObject &object)
        : major(object.value("major").toInt(-1)),
          minor(object.value("minor").toInt(-1)),
          hw(object.value("hw").toString()),
          fwName(object.value("fwName").toString()),
          uuid(QByteArray::fromHex(object.value("uuid").toString().toLatin1())),
          paired(object.value("isPaired").toBool()),
          testBuild(object.value("isTestFw").toInt()),
          hwType(object.value("hwType").toInt()),
          customConfigs(object.value("customConfigNum").toInt()),
          hasQmlHw(object.value("hasQmlHw").toBool()),
          qmlHwFullscreen(object.value("qmlHwFullscreen").toBool()),
          hasQmlApp(object.value("hasQmlApp").toBool()),
          qmlAppFullscreen(object.value("qmlAppFullscreen").toBool()),
          nrfNameSupported(object.value("nrfNameSupported").toBool()),
          nrfPinSupported(object.value("nrfPinSupported").toBool()),
          hwConfCrc(static_cast<quint32>(object.value("hwConfCrc").toInteger())),
          lbmBcVersion(object.value("lbmBcVersion").toInt()) {}

    Q_INVOKABLE QString hwTypeStr() const {
        switch (hwType) {
        case 0: return QStringLiteral("VESC");
        case 1: return QStringLiteral("VESC BMS");
        case 2: return QStringLiteral("Custom Module");
        default: return QStringLiteral("Unknown Hardware");
        }
    }

    int major;
    int minor;
    QString hw;
    QString fwName;
    QByteArray uuid;
    bool paired;
    int testBuild;
    int hwType;
    int customConfigs;
    bool hasQmlHw;
    bool qmlHwFullscreen;
    bool hasQmlApp;
    bool qmlAppFullscreen;
    bool nrfNameSupported;
    bool nrfPinSupported;
    quint32 hwConfCrc;
    int lbmBcVersion;
};

int main(int argc, char **argv) {
    QGuiApplication app(argc, argv);
    const auto args = app.arguments();
    if (args.size() < 2 || args.size() > 3) {
        std::cerr << "usage: controller-qml-descriptor DESCRIPTOR [FIRMWARE_JSON]\n";
        return 2;
    }

    QJsonParseError error{};
    const auto input = QJsonDocument::fromJson(args.value(2, "{}").toUtf8(), &error);
    if (!input.isObject()) {
        std::cerr << "Firmware identity must be a JSON object\n";
        return 2;
    }

    FirmwareIdentity identity(input.object());
    QQmlEngine engine;
    QQmlComponent component(&engine);
    QFile file(args.at(1));
    if (!file.open(QIODevice::ReadOnly)) {
        std::cerr << "Could not read the package descriptor\n";
        return 1;
    }
    component.setData(file.readAll(), QUrl::fromLocalFile(QFileInfo(file).absoluteFilePath()));
    std::unique_ptr<QObject> descriptor(component.create());
    if (!qobject_cast<QQuickItem *>(descriptor.get())) {
        std::cerr << "Could not load package descriptor as a Qt Quick Item\n" << qPrintable(component.errorString());
        return 1;
    }

    QJsonObject result;
    for (const char *name : {"pkgName", "pkgDescriptionMd", "pkgLisp", "pkgQml",
             "pkgQmlIsFullscreen", "pkgOutput", "icon", "iconLight"}) {
        const auto value = descriptor->property(name);
        if (value.isValid()) {
            result.insert(QString::fromLatin1(name), QJsonValue::fromVariant(value));
        }
    }

    QJSEngine::setObjectOwnership(&identity, QJSEngine::CppOwnership);
    QJSEngine::setObjectOwnership(descriptor.get(), QJSEngine::CppOwnership);
    const auto root = engine.newQObject(descriptor.get());
    const auto predicate = root.property(QStringLiteral("isCompatible"));
    if (predicate.isCallable()) {
        const auto compatible = predicate.callWithInstance(root, {engine.newQObject(&identity)});
        if (compatible.isError() || compatible.isUndefined()) {
            std::cerr << "Package compatibility predicate failed: " << qPrintable(compatible.toString()) << '\n';
            return 1;
        }
        result.insert(QStringLiteral("compatible"), compatible.toBool());
    } else {
        result.insert(QStringLiteral("compatible"), QJsonValue::Null);
    }

    std::cout << QJsonDocument(result).toJson(QJsonDocument::Compact).toStdString() << '\n';
}

#include "descriptor.moc"
