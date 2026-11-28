// The list of things an agent can ask the figure to do. One list, three wrappers (OpenAI-style, Anthropic-style, MCP),
// used by the page, the HTTP bridge and the MCP server alike.

export function toolList(fig) {
  const ids = fig.parts.map((part) => part.id).join(", ");
  const none = { type: "object", properties: {} };
  const list = [
    { name: "list_parts", description: "List every part of the figure with its id, number, name, size and what it does.", parameters: none },
    { name: "highlight_part", description: `Highlight one part and move the camera to it. "part" may be an id, a number (1-${fig.parts.length}) or a name. Part ids: ${ids}.`, parameters: { type: "object", properties: { part: { type: "string", description: "Part id, number or name." }, fly: { type: "boolean", description: "Move the camera to the part. Default true." } }, required: ["part"] } },
    { name: "clear_highlight", description: "Remove the highlight and show the whole figure.", parameters: none },
    { name: "next_part", description: "Highlight the next part in order.", parameters: none },
    { name: "previous_part", description: "Highlight the previous part in order.", parameters: none },
    { name: "set_view", description: "Jump to a preset camera view.", parameters: { type: "object", properties: { view: { type: "string", enum: ["3d", "top", "front", "side"] } }, required: ["view"] } },
    { name: "rotate", description: "Rotate the camera around the figure. Positive degrees turn right, negative turn left.", parameters: { type: "object", properties: { degrees: { type: "number" } }, required: ["degrees"] } },
    { name: "tilt", description: "Tilt the camera. Positive degrees move towards the top view, negative towards eye level.", parameters: { type: "object", properties: { degrees: { type: "number" } }, required: ["degrees"] } },
    { name: "zoom", description: "Zoom by a factor. 2 is twice as close, 0.5 is twice as far.", parameters: { type: "object", properties: { factor: { type: "number" } }, required: ["factor"] } },
    { name: "pan", description: `Slide the view, in ${fig.units || "figure units"}. "right" moves the view right, "up" moves it up the screen.`, parameters: { type: "object", properties: { right: { type: "number" }, up: { type: "number" } } } },
    { name: "set_camera", description: "Set the camera exactly. Any field left out keeps its value. Tilt runs from 4 (eye level) to 89 (top view).", parameters: { type: "object", properties: { rotate_deg: { type: "number" }, tilt_deg: { type: "number" }, distance: { type: "number" }, target: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" } } } } } },
    { name: "set_labels", description: "Show or hide the name labels.", parameters: { type: "object", properties: { visible: { type: "boolean" } }, required: ["visible"] } },
    { name: "reset", description: "Return to the starting view with nothing highlighted.", parameters: none },
    { name: "get_state", description: "Report what is highlighted, which step is showing and where the camera is.", parameters: none },
    { name: "command", description: "Run a plain-language command such as 'show the pump', 'top view', 'zoom in', 'rotate left 30', 'next step', 'hide labels'.", parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  ];
  if (fig.steps.length)
    list.push(
      { name: "list_steps", description: "List the steps of the walkthrough with their titles and text.", parameters: none },
      { name: "go_to_step", description: `Show one step of the walkthrough (1-${fig.steps.length}). It highlights that step's parts, shows its flow and moves the camera.`, parameters: { type: "object", properties: { step: { type: "number" } }, required: ["step"] } },
      { name: "next_step", description: "Show the next step of the walkthrough.", parameters: none },
      { name: "previous_step", description: "Show the previous step of the walkthrough.", parameters: none },
    );
  if (fig.flows.length) list.push({ name: "show_flow", description: `Show or hide a flow line drawn on the figure. Flow ids: ${fig.flows.map((flow) => flow.id).join(", ")}.`, parameters: { type: "object", properties: { flow: { type: "string" }, visible: { type: "boolean", description: "Default true." } }, required: ["flow"] } });
  return list;
}
export const toOpenAI = (list) => list.map((tool) => ({ type: "function", function: tool }));
export const toAnthropic = (list) => list.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters }));
export const toMcp = (list) => list.map(({ name, description, parameters }) => ({ name, description, inputSchema: parameters }));
