import { Toaster as SonnerToaster } from "sonner";
import MingcuteCloseLine from "~icons/mingcute/close-line";

export function Toaster() {
	return (
		<SonnerToaster
			position="bottom-right"
			className="hubble-toaster"
			closeButton
			icons={{ close: <MingcuteCloseLine className="size-3.5" /> }}
			richColors
			toastOptions={{
				closeButtonAriaLabel: "Dismiss notification",
				classNames: {
					toast: "hubble-toast",
					title: "hubble-toast-title",
					description: "hubble-toast-description",
					actionButton: "hubble-toast-action",
					cancelButton: "hubble-toast-cancel",
					closeButton: "hubble-toast-close",
				},
			}}
		/>
	);
}
