import { type ExtensionContext, parseSkillBlock, UserMessageComponent } from "@earendil-works/pi-coding-agent";

const PENDING_PROMPT_WIDGET = "pi-project-memory-pending-prompt";

/**
 * Shows the submitted prompt while `before_agent_start` waits for recall. Pi adds
 * the message to the chat only after that hook returns.
 */
export function showPendingPrompt(ctx: ExtensionContext, prompt: string): void {
	if (ctx.mode !== "tui") return;
	const skill = parseSkillBlock(prompt);
	const text = skill ? [`/skill:${skill.name}`, skill.userMessage].filter(Boolean).join(" ") : prompt;
	ctx.ui.setWidget(PENDING_PROMPT_WIDGET, () => new UserMessageComponent(text));
}

export function hidePendingPrompt(ctx: ExtensionContext): void {
	if (ctx.mode === "tui") ctx.ui.setWidget(PENDING_PROMPT_WIDGET, undefined);
}
