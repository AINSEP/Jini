export const FIELD_SETTINGS_KEYS = [
  // 0–17: type names, registry order
  "Short text", "Paragraph", "Email", "Phone", "Website address", "Number", "Slider", "Date", "Time", "Date and time",
  "Dropdown", "Multi-select list", "Radio buttons", "Checkbox", "Checkboxes", "Toggle switch", "File upload", "Hidden value",
  // 18–21: type picker groups
  "Text", "Choices", "Numbers and dates", "Other",
  // 22–27: dialog and table
  "Field settings —", "Settings for field \"{name}\"", "CSS classes and HTML attributes", "Required", "Settings", "Placeholder",
  // 28–38: help text and options
  "Help text", "Shown under the field and read out by screen readers.", "Options",
  "The label is what visitors see. The value is what the submission stores; it follows the label until you edit it.",
  "Option {n} label", "Option {n} value", "Option {n} selected by default", "Move option {n} up", "Move option {n} down", "Remove option {n}", "Add option",
  // 39–55: defaults, limits and uploads
  "Default", "Checked by default", "None", "Length", "Min length", "Min", "Max", "Pattern",
  "Optional. The whole answer must match it, e.g. [0-9]+ for digits only. Groups, | and repeating more than once are not supported.",
  "Range", "Step", "Files", "Leave all unticked to accept every safe type: images, video and PDF.", "Images", "Videos", "PDF", "Max size (MB)",
  // 56–64: validation messages
  "Length must be a whole number.", "Minimum must not be above maximum.", "That pattern isn't supported.", "Enter numbers for min, max and step.",
  "Step must be above 0.", "Add at least one option.", "Each option needs a label and a unique value.", "Default must be a number.", "Max size must be up to 10 MB.",
] as const;
export const FORMS_LEAVE_GUARD_KEYS = [
  "Discard unsaved changes?",
  "Your changes to this form have not been saved.",
  "Discard changes",
  "Keep editing",
  "Classes are unrestricted, e.g. Tailwind md:col-span-2. Attribute names must be aria-*, data-* or a safe layout attribute; event handlers like onclick are rejected.",
] as const;
export const FORMS_PROVIDER_SETTINGS_KEYS = [
  "Where answers go",
  "Loading form providers…",
  "Answers are saved in this site's inbox.",
  "Answers are checked against your form's fields.",
  "Spam protection is on.",
  "Bots and repeat sends are blocked. By default a visitor can send a form up to 5 times a minute, and no sooner than 1 second after opening it.",
  "Pages you export may be less protected. If you write your own embed code, keep the hidden fields from the copied HTML.",
  "If you change this, your fields and past answers are kept. Then publish again every page that shows this form.",
  "This form can't collect answers because its form provider is off or failing. Enable its plugin in Plugins, or choose another form provider. Your saved selection is kept, and other changes still save.",
] as const;
