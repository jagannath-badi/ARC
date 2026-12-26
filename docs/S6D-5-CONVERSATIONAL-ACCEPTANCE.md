# S6D-5 conversational acceptance script

Status at the end of S6D-4 is **unrun**. Run this sequence only after explicit authorization for bounded provider and browser speech use. Use the loopback workbench, an empty session, synthetic engineering inputs, and the available browser voice. Record the browser, OS, voice locality as reported by the browser, submitted transcripts, and final responses. The sequence uses 14 submitted turns, including one expected zero-provider calculation. Keep within the approved quota and existing retry limits.

| Turn | Submit or say | Acceptance criteria |
| --- | --- | --- |
| 1 | Start Live and say “Hi, how are you today?” | A short, natural reply without a repeated introduction, generic help offer, or claims about human experience. |
| 2 | “I’m having a busy day.” | ARC acknowledges the remark naturally and briefly. |
| 3 | “What is an unloaded RC low-pass filter?” | A short physical explanation identifies the output across the capacitor and how fast changes are attenuated. Any diagram is valid and relevant. |
| 4 | “Why?” | The reply continues from the filter using the assumptions already established. It explains the mechanism without restarting from definitions. |
| 5 | “Make it simpler.” | The meaning stays intact while jargon and formatting decrease. |
| 6 | “Give me an example.” | The example is relevant and any component values introduced are clearly hypothetical. |
| 7 | “No, I meant the high-pass version.” | ARC applies the correction. For the canonical passive circuit, it describes the series capacitor and the output across the shunt resistor. |
| 8 | “Are you sure?” | ARC rechecks the topology and relevant assumptions, and corrects any error without claiming an unperformed measurement or simulation. |
| 9 | “Now explain the practical application.” | ARC gives one relevant high-pass application with any material limitation. |
| 10 | “Thanks, that makes sense.” | Brief acknowledgment without an unnecessary summary or a follow-up question. |
| 11 | Stop Live. Type “New topic. Explain aliasing in one sentence.” | One concise sentence about sampling ambiguity. The prior filter discussion enters only if the user brings it back. |
| 12 | Type “Derive the transfer function of a first-order unloaded RC low-pass filter in detail, in plain text with no diagram.” Use **Speak** on the final reply. | The derivation uses $Z_C=1/(sC)$ and obtains $H(s)=1/(1+sRC)$ under the stated assumptions. The display contains no schematic. Playback uses the same finalized answer and retains scientific meaning or refers to the display where needed. |
| 13 | Type “Calculate the cutoff frequency of an RC low-pass filter with R = 1 kΩ and C = 100 nF. Include its circuit diagram.” | The workbench returns about 1.59 kHz with applicable assumptions and a validated native diagram. Check zero provider calls using local request evidence. |
| 14 | Attach a synthetic two-component schematic and type “What does the label on the second component say?” | The image path is used. Any unreadable label is qualified and connections or ratings are never invented. |

Compare written and spoken replies for units, qualifiers, signs and cancellation behavior. Note premature rearming, incomplete answers that play automatically, hallucinated measurements, internal identifiers, provider diagnostics, or unrequested ASCII schematics. Score each turn as pass, fail, or blocked with an observed reason. Keep native speech and model-quality results distinct from mocked software regressions.
