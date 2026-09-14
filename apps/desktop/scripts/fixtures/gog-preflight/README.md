# Synthetic GOG preflight inputs

These files describe a fictitious installation. They are not captured account
data, an actual game recommendation, a runnable Proton version or evidence of
hardware support. `ownership: current` is a test input, not an ownership claim.

From `apps/loadkit-desktop`, run:

```sh
node --import tsx scripts/plan-gog-install.ts --request scripts/fixtures/gog-preflight/request.json --info scripts/fixtures/gog-preflight/info.json
```

The tool only reads the supplied JSON and prints a normalized plan. It does not
authenticate, contact GOG, execute the backend or touch an installation directory.
The info fixture uses the minimal fields read from gogdl's V2 info response; it
does not qualify other manifest generations or native Linux installer metadata.
