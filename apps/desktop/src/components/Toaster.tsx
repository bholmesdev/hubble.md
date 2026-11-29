import { Toaster as SonnerToaster } from "sonner";

export function Toaster() {
	return (
		<SonnerToaster
			position="bottom-right"
			className="hubble-toaster"
			richColors
			toastOptions={{
				classNames: {
					toast: "hubble-toast",
					title: "hubble-toast-title",
					description: "hubble-toast-description",
					actionButton: "hubble-toast-action",
					cancelButton: "hubble-toast-cancel",
				},
			}}
		/>
	);
}
