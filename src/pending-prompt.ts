import { type ExtensionContext, parseSkillBlock, UserMessageComponent } from "@earendil-works/pi-coding-agent";

const PENDING_PROMPT_WIDGET = "pi-project-memory-pending-prompt";

/**
 * Shows the submitted prompt while `before_agent_start` waits for recall. Pi adds
 * the message to the chat only after that hook returns.
 */
export class PendingPrompt {
	private visible = false;

	show(ctx: ExtensionContext, prompt: string, outputPad = 1): void {
		if (ctx.mode !== "tui") return;
		const skill = parseSkillBlock(prompt);
		const text = skill ? [`/skill:${skill.name}`, skill.userMessage].filter(Boolean).join(" ") : prompt;
		this.visible = true;
		ctx.ui.setWidget(PENDING_PROMPT_WIDGET, () => new UserMessageComponent(text, undefined, outputPad));
	}

	hide(ctx: ExtensionContext): void {
		if (!this.visible) return;
		this.visible = false;
		if (ctx.mode === "tui") ctx.ui.setWidget(PENDING_PROMPT_WIDGET, undefined);
	}
}
