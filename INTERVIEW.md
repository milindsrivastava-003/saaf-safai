# Interview Questions — Saaf Safai (Beginner to Advanced)

---

## BEGINNER

**Q1. What does this app do?**
It scans your phone's photos and files, finds duplicates and blurry photos, and lets you delete them to free up space. Everything runs on-device — no server, no internet.

---

**Q2. What is perceptual hashing?**
A normal hash (MD5, SHA) changes completely if even one pixel changes. A perceptual hash (dHash) gives similar values for similar-looking images. Two photos that look the same will have hashes that are close to each other.

---

**Q3. What is dHash?**
Difference Hash.
1. Resize image to 9×8 pixels
2. Convert to grayscale
3. For each row, compare each pixel to the one next to it
4. If left > right → 1, else → 0
5. You get 64 bits (8 rows × 8 comparisons)

That 64-bit number is the dHash.

---

**Q4. How do you check if two images are duplicates?**
Compare their dHash values using Hamming distance — count how many bits are different. If ≤ 8 bits differ, treat them as duplicates.

```
image A dHash: 1101...0011
image B dHash: 1101...0010
                          ^ 1 bit different → duplicates
```

---

**Q5. What is a cache and why do we use it here?**
Hashing an image is slow (resize → decode → compute). If the same photo hasn't changed, there's no reason to re-hash it. We store the result in SQLite (keyed by file id + modification time). On the next scan, if the file hasn't changed, we just read from the DB instead of doing all the native work again.

---

**Q6. What is SQLite?**
A lightweight database stored as a single file on the device. No server needed. We use it here as a key-value store for hash results.

---

**Q7. What is the Storage Access Framework (SAF)?**
Android's API that lets users pick a folder and grant the app permission to read/write files in it — without giving full storage access. Used here for scanning Downloads, WhatsApp media, etc.

---

**Q8. What is Zustand?**
A minimal state management library for React. Like Redux but much simpler. All screens read from the same store, so when the scan finishes, every screen that depends on that data updates automatically.

---

## INTERMEDIATE

**Q9. Walk me through what happens when the user taps the scan button.**

1. Request gallery permission from OS
2. List all assets via MediaLibrary (paginated, 200 at a time)
3. For each asset — check hash cache first
4. Cache miss → resize to 256px JPEG → Skia decode → compute dHash + blur score → write to cache
5. After all assets processed → run grouping algorithm
6. Update store → UI re-renders with results

---

**Q10. Why resize to 256px before hashing?**
Decoding a full 12MP photo to raw pixels is slow and uses a lot of memory. A 256px thumbnail has the same perceptual content for duplicate detection purposes. It's a speed/accuracy tradeoff that works well in practice.

---

**Q11. What is a worker pool and why do we use one?**
Instead of processing one photo at a time (slow), we run N tasks at the same time. Here we use 4 concurrent workers. Each worker picks the next unprocessed file, hashes it, then picks the next one. Since most of the time is spent waiting on native I/O (disk read, image decode), running 4 at once overlaps that wait time.

```
Worker 1: [hash photo 1]         [hash photo 5]
Worker 2:    [hash photo 2]         [hash photo 6]
Worker 3:       [hash photo 3]         [hash photo 7]
Worker 4:          [hash photo 4]         [hash photo 8]
```

---

**Q12. How is blur detection done?**
Using Laplacian variance.
1. Get the grayscale pixel values
2. Apply the Laplacian operator (detects edges)
3. Calculate the variance of the result
4. Low variance = few edges = blurry image
5. Threshold: blurScore < 60 → blurry

---

**Q13. How does the cache invalidation work?**
Cache key = `file_id + modification_time`. If the file is edited, its modification time changes, so the key doesn't match → cache miss → re-hash. Simple and correct for this use case.

---

**Q14. What's the difference between gallery scan and folder scan?**

| | Gallery Scan | Folder Scan |
|---|---|---|
| Source | Android MediaStore | User-picked SAF folder |
| File IDs | MediaLibrary asset IDs | SAF content:// URIs |
| Delete API | `deleteAssetsAsync()` | `SAF.deleteAsync()` |
| Permission | Photo library permission | Folder picker (no extra permission) |
| Covers | All camera photos/videos | Only chosen folder |

The app tracks `usingGallerySource` flag so deletion always uses the right API.

---

**Q15. Why store dHash as a bigint and not a number?**
JavaScript `number` is a 64-bit float, which can only represent integers exactly up to 2^53. A dHash is a full 64-bit integer. Any hash with high bits set would get silently corrupted in a regular `number`, breaking Hamming distance comparisons. `bigint` is exact for any integer size.

---

**Q16. What happens after the user swipes to delete?**
1. Photo goes into a `trash` array in the store
2. Cursor moves to next review item
3. When user taps "Confirm delete" at the end:
   - Delete all trash items in one batch
   - Remove their cache entries
   - Re-run `groupDuplicates()` on remaining media
   - Update store → navigate to Summary screen

---

## ADVANCED

**Q17. Explain the union-find algorithm used for grouping.**
Union-find (also called Disjoint Set Union) groups items that are connected.

```
photos: A, B, C, D, E

A ≈ B (hamming ≤ 8) → union(A, B)
B ≈ C (hamming ≤ 8) → union(B, C)  → A, B, C are now one group
D ≈ E (hamming ≤ 8) → union(D, E)  → D, E are another group
```

Path compression makes repeated `find()` calls near O(1). This is much better than comparing every pair (O(n²)) because we stop adding to a group as soon as we find the root.

---

**Q18. How is the "best photo to keep" (suggestedKeeper) chosen?**
Priority order within a group:
1. Largest file size (higher quality)
2. If tied → larger pixel dimensions (width × height)
3. If tied → most recently modified

The others in the group are shown as deletion candidates during review.

---

**Q19. Why does the app use Skia for image decoding instead of a JS library?**
Decoding a JPEG/PNG to raw pixel data must happen in native C++ to be fast enough. Skia is Google's 2D graphics engine (used in Chrome and Android). `react-native-skia` exposes `MakeImageFromEncoded()` and `readPixels()` which run natively and return a `Uint8Array` back to JS. A pure-JS decoder would be 10–50x slower.

---

**Q20. What are the failure modes in the hashing pipeline and how are they handled?**

| Failure | Handling |
|---|---|
| File not readable | `dHash = null`, `hashFailed = true`, counted in metrics |
| Skia can't decode | Returns `null`, warning logged, file skipped |
| Native call hangs | `withTimeout(20s)` wraps every `processAsset()` call |
| Video keyframe fails | Falls back to metadata-only (no hash → won't match duplicates) |

Files with `dHash = null` never match anything, so they don't cause false positives — they just don't participate in duplicate detection.

---

**Q21. What is the time complexity of the full pipeline?**

| Step | Complexity |
|---|---|
| List all assets | O(n) |
| Hash each file | O(n) — parallelized with worker pool |
| Cache lookup per file | O(1) — SQLite primary key lookup |
| Pairwise comparison | O(n²) naively, but... |
| Union-find grouping | ~O(n · α(n)) ≈ O(n) with path compression |

The bottleneck in practice is hashing (I/O + native decode), not the algorithm.

---

**Q22. Why not use MD5/SHA for duplicate detection?**
Cryptographic hashes are exact — one different pixel = completely different hash. Two photos taken a second apart, or the same photo saved at different JPEG quality levels, will have totally different SHA256 hashes but look identical to a human. Perceptual hashing is designed for "looks the same" not "is byte-identical".

---

**Q23. How would you scale this if it needed a backend?**

The on-device design was a deliberate choice (privacy — photos never leave the phone). But if you needed a backend:

- Upload dHash values (not the photos) to a server
- Server runs cross-user duplicate detection (find photos that look the same across accounts)
- Backend stores: `user_id · asset_id · dHash · blur_score` in a vector DB
- Use approximate nearest neighbor search (like FAISS) to find similar hashes at scale
- Photos stay on device, only 64-bit hashes travel over the network

---

**Q24. What would break if you removed the hash cache?**
Every scan would re-hash every photo from scratch. For a library of 5000 photos at ~200ms per photo = 1000 seconds (~17 minutes) per scan. With cache, only new/changed photos get hashed. Second scan of the same library takes seconds.

---

**Q25. How does junk classification work?**

```
file extension → category
  .apk, .xapk       → apk
  .zip, .rar, .tar  → archive
  .pdf, .doc, .xlsx → document
  .tmp, .log, .bak  → temp
  image/video ext   → null (not junk scanner's job)
```

Then two extra flags:
- `duplicateGroupId` — same filename + same size as another file in the scan
- `looksUnused` — file > 10MB AND not modified in 90 days

A file is a "junk candidate" if: it has a category AND (it's a duplicate OR it looksUnused).

---

**Q26. What's the memory risk in this pipeline and how is it managed?**
Reading a 12MP photo as raw RGBA = 12,000,000 × 4 bytes = ~46MB in memory. With 4 concurrent workers that's up to ~184MB just for pixel buffers. This is managed by:
1. Resizing to 256px first (→ ~256KB per image instead of ~46MB)
2. The intermediate thumbnail file is deleted immediately after hashing (`finally` block)
3. Skia `image.dispose()` is called after `readPixels()` to free native memory

---
