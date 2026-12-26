# Third-Party Notices and Attribution

The ARC **software** (React/TypeScript frontend, shared contracts, Node.js serverless handlers, and tests authored by Jagannath Badi) is licensed under the [MIT License](LICENSE). **That MIT license does not apply to third-party works, dependencies, fonts, datasets, or ShareAlike-licensed knowledge entries listed below.**

---

## 1. Curated Knowledge Pack (`frontend/api/_lib/knowledge/data/etc-knowledge-v1.json`, v1.3.0)

Inventory verified programmatically: **45 entries** (`43` `reviewed` and indexed; `2` `pending_review` unindexed with zero sources) and **50 unique source occurrences** across **12 unique works**. See [LICENSE-CONTENT.md](frontend/api/_lib/knowledge/data/LICENSE-CONTENT.md) for content-license separation.

### 1.1 Permissive & Public-Domain Sources (39 Occurrences)

| Author / Organization | Work | License | Occurrences | Source URL |
| --- | --- | --- | ---: | --- |
| Tony R. Kuphaldt | *Lessons In Electric Circuits, Vol. I (DC)* | CC BY 4.0 | 10 | https://www.ibiblio.org/kuphaldt/electricCircuits/DC/ |
| Tony R. Kuphaldt | *Lessons In Electric Circuits, Vol. II (AC)* | CC BY 4.0 | 6 | https://www.ibiblio.org/kuphaldt/electricCircuits/AC/ |
| Tony R. Kuphaldt | *Lessons In Electric Circuits, Vol. III (Semiconductors)* | CC BY 4.0 | 5 | https://www.ibiblio.org/kuphaldt/electricCircuits/Semi/ |
| Tony R. Kuphaldt | *Lessons In Electric Circuits, Vol. IV (Digital)* | CC BY 4.0 | 10 | https://www.ibiblio.org/kuphaldt/electricCircuits/Digital/ |
| QUDT.org | *QUDT Quantities, Units, Dimensions and Types* | CC BY 4.0 (`dataset_open_license`) | 1 | https://www.qudt.org/ |
| Richard Baraniuk et al. (OpenStax CNX / Engineering LibreTexts) | *Signals and Systems* | CC BY 3.0 | 4 | https://eng.libretexts.org/Bookshelves/Electrical_Engineering/Signal_Processing_and_Modeling/Signals_and_Systems_(Baraniuk_et_al.) |
| Bill Wilson (Rice University / OpenStax CNX / Engineering LibreTexts) | *Introduction to Physical Electronics* | CC BY 1.0 | 2 | https://eng.libretexts.org/ |
| National Institute of Standards and Technology (NIST) | *NIST Metric (SI) Prefixes and NIST SP 330* | Public Domain (17 U.S.C. § 105) | 1 | https://www.nist.gov/pml/owm/metric-si-prefixes |

### 1.2 ShareAlike Sources (11 Occurrences — Separate Content License, NOT MIT)

Pure mathematical equations and scientific facts are not copyrightable, but any prose in these entries that adapts the cited works must be redistributed under the corresponding ShareAlike license (not MIT). Original authors do not endorse ARC.

| Author / Organization | Work | License | Occurrences | Entries | Source URL |
| --- | --- | --- | ---: | --- | --- |
| Steven W. Ellingson (VT Publishing, 2018) | *Electromagnetics, Vol. 1* (Ch. 3, 4, 5, 7, 8, 9) | CC BY-SA 4.0 | 6 | `em_transmission_lines_vswr`, `em_vector_calculus_coordinates`, `em_electrostatics_magnetostatics` (×2), `em_maxwells_equations_boundaries`, `em_wave_propagation_polarization` | https://doi.org/10.21061/electromagnetics-vol-1 |
| Steven W. Ellingson (VT Publishing) | *Electromagnetics, Vol. 2* (Ch. 6) | CC BY-SA 4.0 | 1 | `em_waveguides_cutoff` | https://doi.org/10.21061/electromagnetics-vol-2 |
| Richard Barry / FreeRTOS | *Mastering the FreeRTOS Real Time Kernel* (Ch. 1–7) | CC BY-SA 4.0 *(note: book is CC BY-SA 4.0; FreeRTOS kernel code is MIT)* | 3 | `emb_mcu_architecture`, `emb_gpio_interrupts_timers`, `emb_rtos_scheduling_concurrency` | https://github.com/FreeRTOS/FreeRTOS-Kernel-Book |
| Bryan Mealy & Fabrizio Tappero | *Free Range VHDL* | CC BY-SA 3.0 | 1 | `dig_vhdl_hdl_fundamentals` | https://github.com/fabriziotappero/Free-Range-VHDL-book |

**Modifications statement:** ARC condensed and reorganized technical concepts into concise structured JSON entries containing definitions, formulas, units, assumptions, limitations, and retrieval keywords. No verbatim textbook chapters are redistributed.

### 1.3 Bibliographic Reference-Only Citations

- `frontend/api/_lib/computation/formulas.ts` includes a bibliographic provenance string (`Sedra & Smith, Microelectronic Circuits`) for a standard electronic formula. No copyrighted textbook text, problems, or figures are copied or ingested into prompts.

### 1.4 Known Source-Locator Caveats (Tracked for Content Refinement)

- `dig_logic_gates_boolean` currently links to Kuphaldt Vol. IV Ch. 3 (`DIGI_3.html`, Logic Gates) and does not yet include a separate locator for Ch. 7 (`DIGI_7.html`, Boolean Algebra).
- Three Baraniuk *Signals and Systems* entries (`sig_continuous_discrete_periodic`, `sig_convolution`, `sig_fourier_laplace_transforms`) point to the book root URL rather than verified deep section pages (`sig_lti_systems` uses a deep URL).
- `emb_serial_interfaces` cites Kuphaldt Vol. IV Ch. 14 (`DIGI_14.html`, Digital Communication), which covers buses, topologies, and serial protocols generally rather than I²C/SPI electrical pull-ups specifically.
- `emb_mcu_architecture` cites Kuphaldt Vol. IV Ch. 15 (`DIGI_15.html`, Digital Storage / Memory) alongside FreeRTOS Ch. 1–2; Ch. 15 covers memory concepts/ROM rather than CPU registers or peripheral buses directly.
- Two `pending_review` entries (`prac_oscilloscope_fundamentals`, `prac_component_ratings_derating`) have zero sources and are excluded from runtime indexing and prompt ingestion.

---

## 2. Fonts and Visual Assets

- **Google Fonts (`Space Grotesk`, `Geist`, `JetBrains Mono`, `STIX Two Text`):** Loaded dynamically at runtime from `fonts.googleapis.com` / `fonts.gstatic.com`. Font files are **not** vendored or redistributed in this repository.
- **KaTeX Fonts & CSS:** Bundled during Vite builds from the npm `katex` package (MIT License).
- **ARC Icon & Manifest (`frontend/public/favicon.svg`, `frontend/public/manifest.json`):** Original project assets.
- **`frontend/public/icons.svg`:** Unreferenced leftover asset; recommended for exclusion/removal prior to public release.

---

## 3. Evaluation Datasets and Fixtures (`frontend/evals/datasets/`)

- **`comm-dev.jsonl` / `comm-manifest.json`** (`0.1.0-comm-draft`): Text-only communication evaluation dataset included in the release candidate (zero image fixtures). Rubrics are draft and not certified by a domain expert.
- **Excluded draft datasets & image fixtures:** `dev.jsonl`, `pilot.jsonl`, `manifest.json`, `fixture-hashes.json`, `README.txt`, `fixtures/{divider_x.png,series_circuit.png}`, and their two dependent test files (`eval-dataset-integration.test.ts`, `eval-live-capability.test.ts`) are **excluded from the public release candidate** pending explicit ownership documentation outside the dataset's draft JSON strings. Live evaluation reports under `frontend/evals/reports/` are excluded via `.gitignore`.

---

## 4. Software Dependencies (`frontend/package-lock.json`)

Programmatic audit of all **242** locked packages in `frontend/package-lock.json`:

| License | Package Count | Notable Packages |
| --- | ---: | --- |
| MIT | 208 | React, Vite, Tailwind CSS, KaTeX, Framer Motion, Lucide, remark/rehype ecosystem, Oxlint |
| MPL-2.0 | 24 | `lightningcss` (1.32.0 / 1.33.0 and platform binaries via `@tailwindcss/node` / Tailwind CSS v4) — file-level weak copyleft; used unmodified |
| ISC | 5 | Standard transitive utilities |
| Apache-2.0 | 2 | `detect-libc` (2.1.2, prod), `typescript` (6.0.3, dev) |
| BSD-2-Clause | 1 | Transitive utility |
| BSD-3-Clause | 1 | Transitive utility |
| 0BSD | 1 | Transitive utility |

No GPL, AGPL, non-commercial, or unknown licenses exist in `frontend/package-lock.json`. Individual dependency copyright notices and license texts remain in their respective npm packages and repositories.

---

## 5. Excluded Material (Not Redistributed)

The following local tooling and prototype files have uncertain/third-party licensing or are local-only artifacts and are **excluded** from the public release (see `.gitignore` and Stage 4 inventory; already-tracked files must be removed from the Git index via `git rm --cached` during final authorized staging):

- `.agent/skills/*` (third-party/local agent skills)
- `.claude/skills/prompt-audit/*` (local tooling)
- `skills-lock.json`
- `arc-botanical-phase6.4.4.html` (frozen local HTML prototype)
- `frontend/evals/reports/` (generated evaluation run artifacts)
- `frontend/public/icons.svg`, `frontend/src/assets/{hero.png,react.svg,vite.svg}` (unreferenced starter assets; untracked from index)
- `frontend/evals/datasets/{dev.jsonl,pilot.jsonl,manifest.json,fixture-hashes.json,README.txt,fixtures/}` and `frontend/tests/{eval-dataset-integration.test.ts,eval-live-capability.test.ts}` (excluded pending explicit fixture ownership records)
- `docs/AGENTS-LEGACY.md`, `docs/ARCHITECTURE-LEGACY.md`, `docs/ARC-PRE-RESTRUCTURE-BASELINE.md` (historical baselines referencing retired configs)

---

## 6. Historical Development Tooling (Commit `100e6ba04fe32d8d141159ec5a9169ba906217e3`, Removed in `v0.1.0-alpha.1`)

Earlier commit `100e6ba04fe32d8d141159ec5a9169ba906217e3` (an ancestor of `origin/main` at `6b4471560356ad0bd8133b22c7e7df61e8d4861f`) stored local AI-agent skill files under `.agent/skills/` and `.claude/skills/`. All of those entries are removed from the `v0.1.0-alpha.1` release tree via index-only removal and are **not** part of ARC's runtime software or published `v0.1.0-alpha.1` files.

> **Important legal disclaimer:** This section provides forward-looking attribution and full license texts for transparency. It does **not** alter historical Git commit objects (commit `100e6ba` itself did not contain the upstream `LICENSE` or `NOTICE` files) and does **not** guarantee retrospective legal compliance.

### 6.1 Redistributed Source Files in Historical Commit `100e6ba`

Where the imported files carried embedded version/license metadata (`impeccable` `SKILL.md`, `web-design-guidelines` `SKILL.md`), that metadata was verified directly in `100e6ba`. Where historical upstream commit hashes were not recorded locally, license terms were checked against the corresponding upstream GitHub repository.

| Historical Path(s) in `100e6ba` | Upstream Repository | License | Verification Basis | Copyright / Attribution Notice |
| --- | --- | --- | --- | --- |
| `.agent/skills/impeccable/` | https://github.com/pbakaus/impeccable | **Apache-2.0** | Embedded `version: 4.10.0`, `license: Apache 2.0`, script `VERSION: 0.1.27` + local upstream clone (`b49177d3...`) `LICENSE` and `NOTICE.md` | `Copyright 2025 Paul Bakaus` (see `NOTICE.md` reproduction below) |
| `.agent/skills/impeccable/scripts/modern-screenshot.umd.js` | https://github.com/qq15725/modern-screenshot | **MIT** | Upstream `LICENSE` | `Copyright (c) 2021-present wxm` |
| `.agent/skills/{brainstorming,receiving-code-review,systematic-debugging,test-driven-development,verification-before-completion,writing-plans}/` | https://github.com/obra/superpowers | **MIT** | Local upstream clone (`22f0b463...`, `v7.0.2`) `LICENSE` | `Copyright (c) 2025 Jesse Vincent` |
| `.agent/skills/web-design-guidelines/` | https://github.com/vercel-labs/agent-skills (guidelines: https://github.com/vercel-labs/web-interface-guidelines) | **MIT** | Embedded `author: vercel`, `version: "1.1.0"` + local clone (`5a37a632...`) `README.md` (`## License` section declares `MIT`; **no root `LICENSE` file and no `license` field in `package.json`**) | Vercel (`author: vercel`; exact root `LICENSE` copyright line absent from clone) |
| `.agent/skills/{clean-architecture,kent-beck-style}/` | https://github.com/nathankim0/clean-architecture-skills | **MIT** | Local upstream clone (`e27a49df...`) `LICENSE` | `Copyright (c) 2026` *(blank holder name upstream)* |
| `.agent/skills/natural-talk/` | https://github.com/chengzhi-c/natural-talk | **MIT** | Local upstream clone (`9c0ac24d...`) `LICENSE` | `Copyright (c) 2026 Natural Talk Contributors` |
| `.agent/skills/review-diff/` | https://github.com/itscloud0/ai-code-review-prompt | **MIT** | Local upstream clone (`1ae1ad3f...`) `LICENSE` | `Copyright (c) 2026 Ilia Sorokin` |

### 6.2 Upstream `NOTICE.md` Contents — `pbakaus/impeccable`

Reproduced from upstream `https://github.com/pbakaus/impeccable/blob/main/NOTICE.md` (local clone `b49177d3...`):

> This project includes content derived from third-party work, used under the terms of its original license.
>
> **Platform Design Skills**
> The `skill/reference/ios.md` and `skill/reference/android.md` platform reference files are distilled from ehmo's `platform-design-skills` (Apple Human Interface Guidelines and Material Design 3 rules), rewritten in Impeccable's voice.
> **Original work:** https://github.com/ehmo/platform-design-skills
> **Original license:** MIT
> **Author:** ehmo

*(Note: Upstream `NOTICE.md` also lists two browser-extension items — Albert Sans / Alumni Sans fonts under SIL OFL 1.1 in `extension/fonts/` and DuckDuckGo `autoconsent` under MPL-2.0 in `extension/walks/consent-rules.js`. Neither `extension/` path was present inside historical commit `100e6ba:.agent/skills/impeccable/`.)*

### 6.3 Gitlink-Only References in Historical Commit `100e6ba` (No Source Files Redistributed)

The following two entries were stored solely as Git `160000` gitlink commit hashes without a `.gitmodules` file; **no upstream source files** were stored in ARC's Git history:

| Historical Path in `100e6ba` | Gitlink Commit Hash | Upstream Repository | Upstream License & Copyright (Local Clone) |
| --- | --- | --- | --- |
| `.agent/skills/taste-skill` | `f6b76575f949707b4e3c37cd86cb44b0b98643e8` *(exact local clone match)* | https://github.com/Leonxlnx/taste-skill | MIT — `Copyright (c) 2026 Leonxlnx` |
| `.agent/skills/ui-ux-pro-max-skill` | `f76d1653d7467fc11fb9d9d79295a421c92ab958` *(hash not in local clone `6ec2bb58...`)* | https://github.com/nextlevelbuilder/ui-ux-pro-max-skill | MIT — `Copyright (c) 2024 Next Level Builder` |

### 6.4 Unresolved Historical Entry (Ownership Not Claimed)

- `.claude/skills/prompt-audit/` (5 files in `100e6ba`, removed from `v0.1.0-alpha.1` release tree): **Provenance remains explicitly unresolved.** A scan of 85,100 files in the local `Ai-skills-library` found **0** exact SHA-256 matches and **0** exact phrase matches (the filename match `anthropics/skills` `claude-api/shared/prompt-audit.md` is unrelated). No `LICENSE`, `NOTICE`, or author header exists inside the 5 files. ARC does **not** claim owner authorship, copyright ownership, or complete retrospective licensing clearance for these files.

### 6.5 Full License Texts for Historical Tooling

#### MIT License (Standard Text)

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

*(Applies with each respective upstream copyright notice listed in Section 6.1.)*

#### Apache License, Version 2.0 (January 2004)

```text
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but not
      limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "{}"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright {yyyy} {name of copyright owner}

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```
