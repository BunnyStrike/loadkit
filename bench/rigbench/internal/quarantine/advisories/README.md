# Upstream advisories

Bundle exclusions shipped with rigbench itself, embedded into the binary.

Use this for a bundle in a PUBLISHED corpus that was later found bad — never
for one operator's own hardware. "My box collided" is a fact about one
machine and belongs in that operator's local `quarantine.d/`, not here.

One file per entry, named `<hash>.yaml`, same schema as a local entry:

```yaml
hash: <64 lowercase hex>
reason: "why this bundle must never contribute to a score"
recorded: "YYYY-MM-DD"
by: "who determined this"
```

These are **advisory**. An operator may suppress any entry here with a local
entry carrying `unquarantine: true`.
