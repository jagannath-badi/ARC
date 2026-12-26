# Knowledge-Pack Content Licensing (`etc-knowledge-v1.json`, v1.3.0)

The root [MIT LICENSE](../../../../LICENSE) applies **only** to ARC-owned software source code authored by Jagannath Badi. It does **not** override or relicense third-party content referenced or adapted inside `etc-knowledge-v1.json`.

## Scope and Idea–Expression Distinction

- Pure scientific facts, standard mathematical equations, SI definitions, and physical laws are not protected by copyright.
- Narrative explanations, curated pedagogy, and examples that adapt third-party openly licensed works remain subject to the original source's attribution and (where applicable) ShareAlike terms.
- Entries marked `pending_review` (`prac_oscilloscope_fundamentals`, `prac_component_ratings_derating`) carry zero sources, are excluded from runtime indexing and prompt ingestion, and require verified provenance before activation.

## Content License Partition (43 Reviewed Entries, 50 Source Occurrences)

### 1. ShareAlike-Referenced Entries (11 Occurrences)

To satisfy ShareAlike obligations conservatively for any explanatory text that could constitute an adaptation of a ShareAlike source, the prose content of the following entries is licensed separately under its corresponding Creative Commons ShareAlike license — **not** under MIT:

#### CC BY-SA 4.0 (10 occurrences)
- `em_vector_calculus_coordinates` — *Electromagnetics, Vol. 1*, Ch. 4 (Steven W. Ellingson, VT Publishing, 2018; DOI `10.21061/electromagnetics-vol-1`)
- `em_electrostatics_magnetostatics` — *Electromagnetics, Vol. 1*, Ch. 5 & Ch. 7 (Steven W. Ellingson, VT Publishing, 2018; DOI `10.21061/electromagnetics-vol-1`)
- `em_maxwells_equations_boundaries` — *Electromagnetics, Vol. 1*, Ch. 8 (Steven W. Ellingson, VT Publishing, 2018; DOI `10.21061/electromagnetics-vol-1`)
- `em_wave_propagation_polarization` — *Electromagnetics, Vol. 1*, Ch. 9 (Steven W. Ellingson, VT Publishing, 2018; DOI `10.21061/electromagnetics-vol-1`)
- `em_transmission_lines_vswr` — *Electromagnetics, Vol. 1*, Ch. 3 (Steven W. Ellingson, VT Publishing, 2018; DOI `10.21061/electromagnetics-vol-1`)
- `em_waveguides_cutoff` — *Electromagnetics, Vol. 2*, Ch. 6 (Steven W. Ellingson, VT Publishing; DOI `10.21061/electromagnetics-vol-2`)
- `emb_mcu_architecture` — *Mastering the FreeRTOS Real Time Kernel*, Ch. 1–2 (Richard Barry / FreeRTOS; `FreeRTOS/FreeRTOS-Kernel-Book`, CC BY-SA 4.0; also cites Kuphaldt Vol. IV Ch. 15, CC BY 4.0)
- `emb_gpio_interrupts_timers` — *Mastering the FreeRTOS Real Time Kernel*, Ch. 5–6 (Richard Barry / FreeRTOS; CC BY-SA 4.0)
- `emb_rtos_scheduling_concurrency` — *Mastering the FreeRTOS Real Time Kernel*, Ch. 3, 4, 7 (Richard Barry / FreeRTOS; CC BY-SA 4.0)

*Modifications:* ARC authored concise structured summaries, formulas, assumptions, limitations, and retrieval metadata. These summaries are not endorsed by the original authors. License text: <https://creativecommons.org/licenses/by-sa/4.0/>.

#### CC BY-SA 3.0 (1 occurrence)
- `dig_vhdl_hdl_fundamentals` — *Free Range VHDL* (Bryan Mealy & Fabrizio Tappero; `fabriziotappero/Free-Range-VHDL-book`, CC BY-SA 3.0)

*Modifications:* ARC authored a concise structured summary, assumptions, limitations, and retrieval metadata. This entry is not endorsed by the original authors. License text: <https://creativecommons.org/licenses/by-sa/3.0/>.

*(Note: For software separation, the ARC application code, API handlers, UI, and tests remain a separate work under MIT; this file governs the curated JSON knowledge-entry content.)*

### 2. Permissive Attribution & Public Domain Entries (39 Occurrences)

All remaining 39 source occurrences across reviewed entries are attributed under permissive licenses or U.S. government public domain:

- **CC BY 4.0** (32 occurrences: 31 `documentation_open_license` + 1 `dataset_open_license`): Tony R. Kuphaldt (*Lessons In Electric Circuits*, Vols. I–IV) and QUDT.org. License: <https://creativecommons.org/licenses/by/4.0/>.
- **CC BY 3.0** (4 occurrences): Richard Baraniuk et al. (*Signals and Systems*, Engineering LibreTexts). License: <https://creativecommons.org/licenses/by/3.0/>.
- **CC BY 1.0** (2 occurrences): Bill Wilson (*Introduction to Physical Electronics*, Engineering LibreTexts). License: <https://creativecommons.org/licenses/by/1.0/>.
- **Public Domain (17 U.S.C. § 105)** (1 occurrence): National Institute of Standards and Technology (NIST SP 330).

No `CC BY-NC`, `CC BY-NC-SA`, `all rights reserved`, or unverified sources are permitted in `etc-knowledge-v1.json` runtime indexing or prompt ingestion. See [THIRD_PARTY_NOTICES.md](../../../../THIRD_PARTY_NOTICES.md) for the full attribution table and known locator caveats.
