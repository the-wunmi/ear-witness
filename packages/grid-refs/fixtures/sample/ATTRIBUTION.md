# Sample reference excerpt

`gb_neso/` holds one real UTC day (2026-10-15) of Great Britain system frequency, normalized
to the Ear Witness reference format (86400 little-endian float32 values in Hz, one per UTC second).

- Source: NESO Data Portal, "System Frequency", file `fnew-2026-10.csv`
  (https://www.neso.energy/data-portal/system-frequency-data)
- Licence: NESO Open Data Licence (https://www.neso.energy/data-portal/ngeso-open-licence).
  Contains data from the National Energy System Operator (NESO).
- The source data is already at 1 s resolution in GMT, so the values are unchanged apart from
  conversion to float32.

`fixtures/sample/` is itself a valid refs directory, so the engine can be pointed at it directly
(`enf match ... --refs packages/grid-refs/fixtures/sample`). `gridrefs install-sample` merges the
day into `$REFS_DIR/gb_neso` without replacing days that are already present.
