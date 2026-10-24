# Archive reader source and notices

Loadkit uses unmodified 7z-wasm 1.2.0 (7-Zip 24.09). Its separately replaceable 7zz.umd.js and 7zz.wasm are in this directory. License.txt and unRarLicense.txt carry the upstream notices; source/LGPL-2.1.txt contains the full LGPL terms. This component decompresses the one hash-verified archive. These licences do not authorize redistribution of mod content.

Corresponding 7-Zip source, the wrapper patch, original build scripts and source provenance/checksums are bundled under source/. The upstream wrapper is https://github.com/use-strict/7z-wasm/tree/v1.2.0; the 7-Zip source archive comes from its official archived 24.09 release on SourceForge. SOURCES.json records verified download hashes. The wrapper patch was checked against the included source with git apply --ignore-whitespace --check, matching upstream build flags.

The original Dockerfile references an upstream URL that now returns 404. Dockerfile.loadkit is a documented adaptation that uses the included source archive and pins Emscripten 4.0.10. From the source directory, a compatible replacement can be built with:

```sh
docker build -f Dockerfile.loadkit -t loadkit-7z-source .
docker run --rm -v "$PWD:/app" -w /app --env-file build-umd.env loadkit-7z-source bash -e build_in_docker.sh
mv 7zz.js 7zz.umd.js
```

Replace the external 7zz.umd.js and 7zz.wasm with the compatible modified build. Loadkit does not require this library to be signed or hash-pinned at runtime. Keep licences and source with any distributed binary. Source/patch compatibility was checked; a bit-for-bit rebuild has not been claimed.
