# Saaf Safai — Sab Kuch Simple Mein

---

## 1. dHash — Photo Ka "Fingerprint"

Normal hash (MD5/SHA) ek pixel change hone par poora badal jaata hai.
dHash differently kaam karta hai — **similar photos ko similar number deta hai**.

**Kaise banta hai dHash:**

```
Original Photo (koi bhi size)
          │
          ▼
   Resize → 9×8 pixels
          │
          ▼
   Grayscale karo (sirf brightness, no color)
          │
          ▼
   Har row mein adjacent pixels compare karo:
   left > right → 1
   left ≤ right → 0
          │
          ▼
   8 rows × 8 comparisons = 64 bits
          │
          ▼
      dHash ready!
   e.g. 1101001110110010...  (64-bit number)
```

**Real example:**
```
Same photo, different brightness:
Photo A dHash: 1101 0011 1011 0010 ...
Photo B dHash: 1101 0011 1011 0011 ...
                                  ^ sirf 1 bit alag

→ Yeh dono duplicates hain ✓
```

---

## 2. Hamming Distance — "Kitna Alag Hai?"

Do dHash values mein **kitne bits different hain** — yahi Hamming Distance hai.

```
A: 1 1 0 1 0 0 1 1
B: 1 1 0 1 0 1 1 1
               ^   ^
           2 bits alag → Hamming Distance = 2
```

**Rule:**
```
Hamming Distance ≤ 8  →  DUPLICATE  ✓
Hamming Distance > 8  →  ALAG photo ✗
```

Agar do photos bilkul same hain → distance = 0
Agar same jagah pe liye gaye, thoda different angle → distance 3-5
Agar completely alag photos → distance 30-40+

---

## 3. Blur Detection — "Photo Blurry Hai Ya Nahi?"

**Laplacian Variance** use karte hain.

**Simple idea:**
Sharp photo mein bahut saare edges hote hain (lines, boundaries).
Blurry photo mein edges smooth ho jaate hain.

```
Sharp photo:          Blurry photo:
█░░░░░░█             ▒▒▒▒▒▒▒▒
█░░░░░░█     →       ▒▒▒▒▒▒▒▒
█░░░░░░█             ▒▒▒▒▒▒▒▒
(hard edges)         (soft edges)
```

**Process:**
```
Grayscale pixels
      │
      ▼
Laplacian operator lagao
(yeh edges detect karta hai)
      │
      ▼
Variance calculate karo
(spread of values)
      │
      ▼
blurScore < 60  →  BLURRY  📷❌
blurScore ≥ 60  →  SHARP   📷✓
```

---

## 4. Worker Pool — "Ek Saath Kai Kaam"

Agar ek-ek photo hash karo:
```
Photo 1 hash karo... wait... done
Photo 2 hash karo... wait... done
Photo 3 hash karo... wait... done
...
1000 photos = bahut slow 🐢
```

Worker Pool ke saath (4 workers):
```
Worker 1: [Photo 1 hash]                    [Photo 5 hash]
Worker 2:      [Photo 2 hash]                    [Photo 6 hash]
Worker 3:           [Photo 3 hash]                    [Photo 7 hash]
Worker 4:                [Photo 4 hash]                    [Photo 8 hash]
         ──────────────────────────────────────────────────────────────▶ time

Same kaam, 4x faster ✓
```

**Kyun kaam karta hai?**
Hashing mein zyada time native I/O mein jaata hai (disk read, image decode).
Is waiting time mein doosra worker apna kaam shuru kar sakta hai.

---

## 5. Hash Cache — "Dobara Kyun Karo?"

Pehli baar scan: 1000 photos hash karo → 5 minutes
Doosri baar scan: same 1000 photos → 5 minutes again? **Nahi!**

```
Photo scan shuru
      │
      ▼
Cache check karo
(id + modification time se)
      │
      ├── HIT (file nahi badla) ──▶ SQLite se result lo → DONE ⚡
      │
      └── MISS (naya file ya badla) ──▶ hash karo → SQLite mein save karo
```

**SQLite mein kya store hota hai:**
```
┌──────────────┬──────────────┬──────────┬───────────┬─────────────┐
│   file_id    │  mod_time    │  dHash   │ blurScore │ fileSizeBytes│
├──────────────┼──────────────┼──────────┼───────────┼─────────────┤
│ asset_123    │ 1720000000   │ 1101...  │   87.3    │   4200000   │
│ asset_456    │ 1719000000   │ 0011...  │   12.1    │   2100000   │
└──────────────┴──────────────┴──────────┴───────────┴─────────────┘
```

Modification time change hua = file badla = cache miss = re-hash.

---

## 6. Union-Find — "Group Banana"

Hmare paas kai similar photos hain. Inhe groups mein kaise daalen?

**Simple example: 5 photos A, B, C, D, E**

```
Step 1: A aur B similar hain (hamming ≤ 8)
        A ── B

Step 2: B aur C similar hain
        A ── B ── C    (teen ka ek group ban gaya)

Step 3: D aur E similar hain
        D ── E         (alag group)

Final result:
  Group 1: [A, B, C]
  Group 2: [D, E]
```

**Union-Find kaise kaam karta hai:**
```
Har photo ka ek "root" (parent) hota hai.

find(A) → A ka root kaun hai?
union(A, B) → dono ka root same kar do

Path Compression:
A → B → C → D (root)
         ↓ compress karo
A → D (seedha root pe)     ← dobara find() fast ho jaata hai
B → D
C → D
```

---

## 7. Suggested Keeper — "Konsa Rakhein?"

Group mein se best photo automatically select hoti hai:

```
Group mein 3 photos hain:
      │
      ▼
Sabse bada file size? ──▶ woh rakho (zyada quality)
      │
      │ (tie)
      ▼
Sabse bada resolution? ──▶ woh rakho
      │
      │ (tie)
      ▼
Sabse latest modified? ──▶ woh rakho
```

Baaki photos → review mein delete candidates ban jaate hain.

---

## 8. Skia — "Native Speed Kyun Chahiye?"

Ek 12MP photo ko raw pixels mein decode karna:
```
12,000,000 pixels × 4 bytes (RGBA) = ~46 MB RAM
```

Yeh kaam JavaScript mein bahut slow hoga.
Skia ek C++ graphics library hai (Chrome aur Android bhi use karta hai).

```
JS Thread:  "Yeh image decode karo"
                │
                ▼
         Skia (C++ Native)
         - MakeImageFromEncoded()
         - readPixels() → RGBA buffer
                │
                ▼
JS Thread:  Uint8Array milti hai → dHash compute karo
```

**Memory protect kaise karte hain:**
```
256px thumbnail banaao (256×256×4 = ~262 KB, not 46 MB)
      │
      ▼
Hash karo
      │
      ▼
image.dispose() ← native memory free karo
thumbnail file delete karo ← disk clean karo
```

---

## 9. Poora Scan Pipeline

```
User taps scan
      │
      ▼
Permission maango
      │
      ├── Denied ──▶ Settings kholo
      │
      └── Granted
            │
            ▼
      Saare assets list karo
      (MediaLibrary, 200 at a time)
            │
            ▼
      ┌─────────────────────────┐
      │     4 Workers           │
      │                         │
      │  File liya              │
      │     │                   │
      │     ▼                   │
      │  Cache check            │
      │     │                   │
      │     ├── HIT → next file │
      │     │                   │
      │     └── MISS            │
      │          │              │
      │          ▼              │
      │     Resize → 256px      │
      │          │              │
      │          ▼              │
      │     Skia decode         │
      │          │              │
      │          ▼              │
      │     dHash + blur        │
      │          │              │
      │          ▼              │
      │     SQLite save         │
      └─────────────────────────┘
            │
            ▼
      grouping.ts
      (union-find se groups banao)
            │
            ▼
      Store update
      (groups, blurry photos, metrics)
            │
            ▼
      UI update → Done screen
```

---

## 10. Gallery vs Folder Scan

```
Gallery Scan                    Folder Scan
─────────────────               ─────────────────
MediaLibrary use karta hai      SAF use karta hai
Poora camera roll               Sirf chosen folder
Permission: Photos access       Permission: Folder picker only
Delete: deleteAssetsAsync()     Delete: SAF.deleteAsync()
IDs: asset IDs                  IDs: content:// URIs
```

App `usingGallerySource` flag rakhta hai taaki delete karte waqt
**galat API na call ho**.

---

## 11. Junk Classification

```
File mila
   │
   ▼
Extension dekho
   │
   ├── .apk / .xapk    → APK category
   ├── .zip / .rar      → Archive category
   ├── .pdf / .doc      → Document category
   ├── .tmp / .log      → Temp category
   ├── image/video ext  → Skip (media scanner ka kaam)
   └── unknown ext      → Skip
   │
   ▼
Do extra checks:
   │
   ├── Same naam + same size koi aur file bhi hai?
   │        → duplicateGroupId set karo
   │
   └── File > 10MB AND 90 din se touch nahi hua?
            → looksUnused = true
   │
   ▼
Junk Candidate = category hai AND (duplicate OR looksUnused)
```

---

## 12. Delete Flow

```
User swipes left (delete) on a photo
         │
         ▼
   trash[] mein add karo
   (abhi kuch delete nahi hua)
         │
         ▼
   Next photo dikhao

... review complete ...

User taps "Confirm Delete"
         │
         ▼
   Gallery source?
         │
         ├── YES → deleteAssetsAsync(ids)
         │          OS ka dialog aata hai
         │
         └── NO  → har file ke liye SAF.deleteAsync(uri)
         │
         ▼
   SQLite cache se bhi hatao
   removeCached(deletedIds)
         │
         ▼
   Remaining photos pe dobara grouping karo
         │
         ▼
   getStorageSnapshot() → free space update
         │
         ▼
   Summary Screen → kitna free hua dikhao
```

---

## 13. Memory Safety

```
Ek photo process karte waqt:

┌────────────────────────────────────────────┐
│  1. Original file path liya                │
│  2. Resize → temp thumbnail file bana      │  ← disk pe
│  3. Skia se decode kiya → RAM mein pixels  │  ← ~262KB (256px)
│  4. dHash + blur calculate kiya            │
│  5. image.dispose() ← Skia memory free     │  ← RAM clean
│  6. thumbnail file delete kiya             │  ← disk clean
└────────────────────────────────────────────┘

4 workers × ~262KB = ~1MB max at a time
(original photo never fully loaded — always thumbnail)
```

---

## 14. bigint Kyun Use Kiya Number Ki Jagah?

```
JavaScript number = 64-bit float
Integers exactly represent: up to 2^53

dHash = 64-bit integer
2^64 = 18,446,744,073,709,551,616

2^64 > 2^53  →  number mein store karo → bits corrupt ho sakti hain
                                       → Hamming distance galat aayegi
                                       → duplicates miss honge ❌

bigint use karo → exact 64-bit → sahi comparison ✓
```

---
