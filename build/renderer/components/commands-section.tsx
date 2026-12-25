import { Renderer } from "@freelensapp/extensions";

import type { Command } from "../api/shared/commands";

const {
  Component: { Notifications, WithTooltip },
} = Renderer;

export async function copyText(label: string, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    Notifications.ok(`${label} copied.`);
  } catch (error) {
    Notifications.checkedError(error, `Could not copy ${label.toLowerCase()}`);
  }
}

export function CommandsSection({ commands, section }: { commands: Command[]; section: string }) {
  return (
    <section className="__ADDON_PREFIX__-section" data-section={section}>
      <h3 className="__ADDON_PREFIX__-section__title">Look further</h3>
      <div className="__ADDON_PREFIX__-list">
        {commands.map(({ label, command }) => (
          <div key={label} className="__ADDON_PREFIX__-row">
            <span className="__ADDON_PREFIX__-row__main">
              <span className="__ADDON_PREFIX__-row__name">{label}</span>
              <code className="__ADDON_PREFIX__-row__reason">{command}</code>
            </span>
            <span className="__ADDON_PREFIX__-row__actions">
              <WithTooltip tooltip="Copies the command, to paste into a terminal">
                <button
                  type="button"
                  className="__ADDON_PREFIX__-button"
                  onClick={() => void copyText(label, command)}
                >
                  Copy
                </button>
              </WithTooltip>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
