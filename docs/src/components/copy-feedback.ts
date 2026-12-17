export function createCopyFeedback(button: HTMLButtonElement, status: HTMLElement) {
	const copyIcon = button.querySelector<HTMLElement>('[data-copy-icon]');
	const copiedIcon = button.querySelector<HTMLElement>('[data-copied-icon]');
	const title = button.title;
	let timer: number | undefined;

	function setCopied(copied: boolean) {
		if (copyIcon) copyIcon.hidden = copied;
		if (copiedIcon) copiedIcon.hidden = !copied;
		button.title = copied ? 'Copied' : title;
	}

	return (copied: boolean, message: string) => {
		window.clearTimeout(timer);
		setCopied(copied);
		status.dataset.copied = String(copied);
		status.textContent = message;

		if (copied) {
			timer = window.setTimeout(() => {
				setCopied(false);
				status.textContent = '';
				delete status.dataset.copied;
			}, 1600);
		}
	};
}
