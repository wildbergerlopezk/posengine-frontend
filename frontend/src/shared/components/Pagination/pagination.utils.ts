export type PaginationToken = number | "ellipsis"

/**
 * Computes a bounded list of page numbers and ellipsis tokens in O(1) time,
 * never allocating an array proportional to `totalPages`.
 */
export function getPaginationRange(
  currentPage: number,
  totalPages: number,
  siblingCount = 1,
): PaginationToken[] {
  const safeTotal = Math.max(0, Math.floor(totalPages))
  if (safeTotal <= 0) return []
  const safeCurrent = Math.min(safeTotal, Math.max(1, Math.floor(currentPage)))
  const safeSiblings = Math.max(0, Math.floor(siblingCount))

  // Small page counts fit directly without ellipsis.
  const maxDirect = safeSiblings * 2 + 5
  if (safeTotal <= maxDirect) {
    return Array.from({ length: safeTotal }, (_, i) => i + 1)
  }

  const leftSibling = Math.max(safeCurrent - safeSiblings, 1)
  const rightSibling = Math.min(safeCurrent + safeSiblings, safeTotal)

  // Avoid showing "..." when it would hide only a single page number.
  const showLeftEllipsis = leftSibling > 3
  const showRightEllipsis = rightSibling < safeTotal - 2

  const tokens: PaginationToken[] = [1]

  if (showLeftEllipsis) {
    tokens.push("ellipsis")
  } else {
    for (let p = 2; p < leftSibling; p++) {
      tokens.push(p)
    }
  }

  const start = Math.max(2, leftSibling)
  const end = Math.min(safeTotal - 1, rightSibling)
  for (let p = start; p <= end; p++) {
    tokens.push(p)
  }

  if (showRightEllipsis) {
    tokens.push("ellipsis")
  } else {
    for (let p = rightSibling + 1; p < safeTotal; p++) {
      tokens.push(p)
    }
  }

  tokens.push(safeTotal)
  return tokens
}

/**
 * Parses a user-entered page jump value and clamps it to `[1, totalPages]`.
 * Returns `null` when input has no digits or there are no pages.
 */
export function parsePageJump(raw: string, totalPages: number): number | null {
  const safeTotal = Math.floor(totalPages)
  if (!Number.isFinite(safeTotal) || safeTotal < 1) return null
  const digits = raw.replace(/\D/g, "")
  if (!digits) return null
  const parsed = Number.parseInt(digits, 10)
  if (!Number.isFinite(parsed)) return null
  return Math.min(safeTotal, Math.max(1, parsed))
}
