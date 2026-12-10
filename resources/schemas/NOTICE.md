# Schema provenance

The `.xml.qz` files reproduce the parameter schema resources from VESC® Tool at commit `6ef2e7a325dc322f9c39d25938be318b775e2861`. The XML includes parameter metadata and upstream help text by Benjamin Vedder and contributors, distributed under GPL-3.0-or-later. The only asset transformation is a four-byte uncompressed size followed by a zlib stream. See the [complete license](../../LICENSE), the [resource manifest](manifest.json), and [corresponding XML sources](https://github.com/vedderb/vesc_tool/tree/6ef2e7a325dc322f9c39d25938be318b775e2861/res/config).

Regenerate these files with `python3 tools/compat/import_schemas.py /path/to/vesc_tool resources/schemas`. The manifest records the original XML hash and size independently of zlib output.
