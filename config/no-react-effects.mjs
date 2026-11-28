import { restrictedReactHooks } from "./restricted-react-hooks.mjs";

export default restrictedReactHooks({
	hooks: ["useEffect", "useLayoutEffect", "useInsertionEffect"],
	followNamespaces: true,
	messages: {
		hook: "React's {{name}} hook is disabled in this repository.",
		reexport: "Re-exporting the React namespace exposes disabled effect hooks.",
	},
});
