import test from "node:test"
import assert from "node:assert/strict"
import {
  getPaginationRange,
  parsePageJump,
} from "../src/shared/components/Pagination/pagination.utils.ts"

test("returns empty array when totalPages is 0 or negative", () => {
  assert.deepEqual(getPaginationRange(1, 0), [])
  assert.deepEqual(getPaginationRange(1, -5), [])
})

test("returns every page directly when totalPages <= 7", () => {
  assert.deepEqual(getPaginationRange(1, 1), [1])
  assert.deepEqual(getPaginationRange(3, 5), [1, 2, 3, 4, 5])
  assert.deepEqual(getPaginationRange(4, 7), [1, 2, 3, 4, 5, 6, 7])
})

test("collapses large page counts at the start without redundant ellipsis", () => {
  assert.deepEqual(getPaginationRange(1, 400), [1, 2, "ellipsis", 400])
  assert.deepEqual(getPaginationRange(3, 400), [1, 2, 3, 4, "ellipsis", 400])
  assert.deepEqual(getPaginationRange(4, 400), [1, 2, 3, 4, 5, "ellipsis", 400])
})

test("shows bounded window in the middle of very large page counts", () => {
  assert.deepEqual(getPaginationRange(500, 1334), [
    1,
    "ellipsis",
    499,
    500,
    501,
    "ellipsis",
    1334,
  ])
  assert.deepEqual(getPaginationRange(1250, 2500), [
    1,
    "ellipsis",
    1249,
    1250,
    1251,
    "ellipsis",
    2500,
  ])
})

test("collapses large page counts at the end without redundant ellipsis", () => {
  assert.deepEqual(getPaginationRange(1334, 1334), [1, "ellipsis", 1333, 1334])
  assert.deepEqual(getPaginationRange(1332, 1334), [
    1,
    "ellipsis",
    1331,
    1332,
    1333,
    1334,
  ])
  assert.deepEqual(getPaginationRange(1331, 1334), [
    1,
    "ellipsis",
    1330,
    1331,
    1332,
    1333,
    1334,
  ])
})

test("clamps out-of-range currentPage values safely", () => {
  assert.deepEqual(getPaginationRange(0, 400), [1, 2, "ellipsis", 400])
  assert.deepEqual(getPaginationRange(9999, 400), [1, "ellipsis", 399, 400])
})

test("parsePageJump handles empty, invalid, negative, and out-of-range inputs", () => {
  assert.equal(parsePageJump("", 100), null)
  assert.equal(parsePageJump("abc", 100), null)
  assert.equal(parsePageJump("5", 0), null)
  assert.equal(parsePageJump("0", 100), 1)
  assert.equal(parsePageJump("42", 100), 42)
  assert.equal(parsePageJump("9999", 100), 100)
  assert.equal(parsePageJump("p. 12", 100), 12)
})
