# webhand Planning Details

## Steps

- Put easy-to-skip requirements in a step, such as submitting a search.
- When the page offers a shortcut to a later step (a result already listed before the search), say in the first step what not to do yet ("Do not open any result yet. Search for ..."), and give the later step the visible condition it waits for ("Open X only after the results show ..."). Only do this where such a shortcut exists, and end that step with what shows it is done ("; done when ... is shown"), since the condition may no longer hold after the step (a submitted form clears its fields).

## Numbers and dates

- Inspect the current value and any displayed `step`, `min`, or `max`.
- A number field also needs the digits in its step, besides the value (see Gotchas in SKILL.md).
- **A date** is written in the format the field asks for (its `placeholder` or `pattern`, a saved fact, or other dates on the page). Name that format, with the order of day and month, in the step that fills it ("Type the date into Start date as MM/DD/YYYY"), since the run log keeps no typed text; leave the value's label as the page words it. When day and month could be swapped and nothing on the page or in the facts tells the order, ask the user before it is submitted.
