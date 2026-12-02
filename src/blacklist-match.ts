/** Keeps pre-enrichment EVM blacklist keys active after an unambiguous chain assignment. */
export function blacklistHoldingMatch(rawHoldingsTable: string, active: "1" | "true"): string {
  return `bl.is_active = ${active} AND (
    bl.token_key = rh.token_key OR (
      rh.chain_id IS NOT NULL
      AND bl.chain_id IS NULL
      AND LENGTH(rh.token_address) = 42
      AND LOWER(SUBSTR(rh.token_address, 1, 2)) = '0x'
      AND LOWER(rh.token_address) <> '0x0000000000000000000000000000000000000000'
      AND bl.token_key = 'na:' || LOWER(rh.token_address)
      AND NOT EXISTS (
        SELECT 1 FROM ${rawHoldingsTable} other
        WHERE other.snapshot_id = rh.snapshot_id
          AND LOWER(other.token_address) = LOWER(rh.token_address)
          AND other.token_key <> rh.token_key
          AND other.token_key <> bl.token_key
      )
    )
  )`;
}
