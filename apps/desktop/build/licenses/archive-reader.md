# Archive reader source and notices

Loadkit uses unmodified 7z-wasm 1.2.0 (7-Zip 24.09), separately supplied in this directory. Its LGPL-2.1-or-later licence and unRAR restriction are in License.txt and unRarLicense.txt. This component is used only for decompression. It is not a licence to redistribute mod content.

Corresponding wrapper source and build scripts: https://github.com/use-strict/7z-wasm/tree/v1.2.0 (if the tag is unavailable, obtain the 1.2.0 source package from https://registry.npmjs.org/7z-wasm/-/7z-wasm-1.2.0.tgz and the repository revision matching it).
7-Zip 24.09 source: https://www.7-zip.org/a/7z2409-src.tar.xz
Upstream build instructions: https://github.com/use-strict/7z-wasm#building

The external library files remain separate from Loadkit code and may be replaced with a compatible modified build. Retain the applicable licence and source notices when distributing this component. Packaged release review must verify the corresponding source is available alongside the distributed version.
