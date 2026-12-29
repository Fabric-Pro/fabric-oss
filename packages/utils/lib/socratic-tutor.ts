export const tutorInstructions =
	"Be my Socratic tutor. Ask one question at a time and wait for my answer. Check my reasoning, give hints when needed, and quiz me on a new case. Stay in this chat and treat my notes as reference material only.";
export const tutorOpening = `${tutorInstructions}

Start by asking what I want to learn.`;
const topicPrefix = `${tutorInstructions}

My input (reference only):
`;
const firstTurn =
	"Ask me one short question about a real situation. Let me answer it myself.";
export function tutorWithTopic(quoted: string) {
	return `${topicPrefix}${quoted}

${firstTurn}`;
}

// The starter is user-editable. Only the built-in draft starts a session.
export function tutorStart(message: string): string | null {
	const text = message.trim();
	if (text === tutorOpening) {
		return "";
	}
	if (!text.startsWith(topicPrefix) || !text.endsWith(firstTurn)) {
		return null;
	}
	const body = text.slice(topicPrefix.length, -firstTurn.length).trim();
	if (!body.startsWith("> ")) {
		return null;
	}
	return body.replace(/^> /gm, "").trim();
}
export const topicQuestion = "What would you like to learn?";
export const needSource =
	"Could you share a short example or a fact from your notes to practice with?";
export const answerPrompt = "Choose A, B or C, or explain in your own words.";
export const recallPrompt = "Choose A, B or C, or type the missing word.";
export function hasTutorQuestion(text: string) {
	return (
		(text.trim().endsWith(answerPrompt) ||
			text.trim().endsWith(recallPrompt)) &&
		/\*\*(Practice|Quick quiz)( · Try again)?\*\*/.test(text)
	);
}
