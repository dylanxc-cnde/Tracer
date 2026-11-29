# Market observation files

Market can retain one local batch of job observations. Open **Explore observed jobs** and download the JSON template. Replace the example metadata and leave `jobs` empty until you have records you can cite and reuse. The file must be UTF-8 JSON up to 1 MiB.

- Use `source.reuse_basis` of `licensed` with the license URL and attribution for a licensed source. Use `user-provided` for observations you can provide. Include a stable source link in either case.
- Use the same collection scope and versioned method for both date windows. `start_on` is inclusive and `end_before` is exclusive. Mark a window complete only when you can account for its coverage. A comparison requires equal, consecutive, complete windows through the observation date.
- Each job needs `source_posting_id`, `title`, `role` and `source_url`. IDs must be unique across the batch. The two periods count by publication date up to the observation date. Later publications remain available separately. Supply `published_on` in `YYYY-MM-DD` form when the source gives the date.
- Optional fields are `employer`, `industry`, `region`, `work_mode`, `workplace` and `card_key`. Use the recorded German region code such as `DE-BE` or leave it unknown. Work modes are `onsite`, `hybrid`, `remote`, `field_based` and `other`.
- A mapped `workplace` needs numeric WGS84 `latitude` and `longitude`, a `label`, a `precision` of `worksite`, `city` or `region`, and a `source_url` for that location. Supply coordinates only when the source or a user check supports them. Remote listings and missing coordinates remain in the list.
- `card_key` links a job to its verified existing local Posting Card. Leave it empty if there is no link. The observation can still be opened at its original source or reviewed through the usual Card import flow.

For one example job, add an object like this to `jobs` and replace the example values with the evidence you have.

```json
{
  "source_posting_id": "example-1",
  "title": "Werkstudentin für Datenanalyse",
  "employer": "Example employer",
  "role": "Data analysis",
  "industry": "Transport",
  "source_url": "https://example.org/original-posting",
  "published_on": "2026-11-25",
  "region": "DE-BE",
  "work_mode": "hybrid",
  "workplace": null,
  "card_key": null
}
```

A rejected upload keeps the previous batch. Refresh reads the last accepted batch stored in the local workspace. The offline map uses Natural Earth as its basemap. It has no live feed, geocoder or travel routing service. [Basemap source and license](../frontend/src/market/germany-boundary.LICENSE.md)
