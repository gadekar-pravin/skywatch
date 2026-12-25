# SkyWatch demo v2: 3–4 minute script for graders

Source for `skywatch-demo-v2.demo.json`. Two missions run live on Gemini, so both servers must be running.

## 1. overview
- **On screen**: Idle Mission Control page.
- **Narration**: This is SkyWatch, an AI agent that plans satellite sightings. A language model can't calculate orbits or check tonight's clouds on its own, so SkyWatch gives it tools that can.

## 2. how-it-works
- **On screen**: Open **How it works**, jump to the ReAct loop, then the 6 tools.
- **Narration**: The How it works page shows the loop. The model picks one tool, Python runs it, and the result returns to the model, for up to twelve rounds. There are six tools: location, orbit, passes, weather, ranking, and alerts.

## 3. radio-live
- **On screen**: Click **ISS radio pass & Doppler**; follow each step live until the answer.
- **Narration**: Here is a live run. Which space station pass over Pune is best for the one forty-five point eight megahertz radio downlink? Each card shows the model's thought, the tool it called, and the result. On the left, the flow graph tracks how each result feeds the next tool. Radio works in daylight and through cloud, so radio passes are ranked by elevation and duration instead.

## 4. radio-orbits
- **On screen**: Same run until it completes.
- **Narration**: The pass times are not guesses. A Python tool takes orbit data published by CelesTrak and runs it through SGP4, the standard model for predicting satellite positions. For a radio mission, the tool also calculates how fast the station is moving toward or away from Pune during each pass. That speed gives the Doppler shift.

## 5. doppler
- **On screen**: Doppler curve, zoomed; the cursor traces it.
- **Narration**: Here is the Doppler curve for the selected pass. The signal arrives above its normal frequency as the station approaches, crosses zero shift at its closest point, and drops below as the station moves away. That tells a radio operator how far to retune.

## 6. alert-launch
- **On screen**: **New mission**, then **Best ISS pass + 15-min reminder**.
- **Narration**: The second mission is harder. It asks for the best pass over Pune and a push reminder fifteen minutes before it rises.

## 7. alert-errors
- **On screen**: The live run continues; the page follows the newest step.
- **Narration**: Watch for the red and orange cards. When a tool rejects a call, it returns an error code and a recovery hint. The model reads them and tries again. The step that succeeds is marked self-corrected. Your limits are never quietly loosened. If the agent has to change the plan, the answer must say so.

## 8. alert-visibility
- **On screen**: Same run, still live.
- **Narration**: To see the station with your own eyes, three conditions have to line up. The sky over Pune must be dark, the station must still be in sunlight, and cloud cover must stay under the limit. For every pass, the ranking tool checks all three conditions. If no pass qualifies, the tool says so, and the model has to decide what to do next.

## 9. alert-finish
- **On screen**: Same run until it completes. The take fails if it takes too long or nothing self-corrects.
- **Narration**: The model is instructed to take every number from a tool result. Location, orbit data, passes, weather, and scores are each saved with an ID, and later steps refer to those IDs.

## 10. answer-and-comparison
- **On screen**: Final answer, then the no-tools comparison.
- **Narration**: The finished answer links to the steps behind it. Below it, the same model answers the same question without any tools. That side has no live orbit or weather data, so its reply can't be checked. On the right, SkyWatch shows the top pass, its peak elevation, and the date of the orbit data.

## 11. instruments
- **On screen**: Select pass 2, then pass 1; globe, cloud chart and sky dome follow.
- **Narration**: Pick any pass in the table, and the globe, cloud chart, and sky dome all follow. The sky dome shows where to look from the start of the pass to the end.

## 12. alerts-drawer
- **On screen**: Open **Alerts**, show the armed in-app rule, click **Simulate trigger**.
- **Narration**: The reminder is now armed. Push isn't set up on this machine, so the agent used an in-app alert instead. The rule is stored in a database, so it survives a restart. Simulate trigger fires a test alert.

## 13. replay
- **On screen**: Replay `run_20261220_103126_694355` at 2x.
- **Narration**: Every run is saved. Pick one from the list, and it plays back step by step, marked as a replay, with no calls to the model.

## 14. logs
- **On screen**: The same run's log on GitHub, scrolling.
- **Narration**: Each run also writes a log with the full trace: every thought, tool call, error, and retry. Secrets are removed before it is saved.

## 15. closing
- **On screen**: Back to Mission Control, then the end card.
- **Narration**: That's SkyWatch. The model decides what to do, the tools do the math, and you can check every step. The code and saved replays are online.
