import {
	type FrameDocumentView,
	FrameRenderer,
} from "@saas/frames/components/FrameRenderer";
import { notFound } from "next/navigation";

/**
 * Internal fixture for the prototype sandbox browser test
 * (`tests/frames/prototype-sandbox.spec.ts`, Fizzy #2611). Renders a prototype
 * frame whose script reports what it can see: the kit and React must be there,
 * the Fabric page runtime must not.
 *
 * Not available in production builds; served at `/app/frames/prototype-check`
 * (see `sandbox-check` for why the folder is a route group).
 */
export const dynamic = "force-dynamic";

const FIXTURE: FrameDocumentView = {
	version: 1,
	kind: "frame",
	title: "Prototype sandbox check",
	metadata: { sourceRunType: "prototype" },
	blocks: [
		{
			id: "prototype",
			type: "html",
			title: "Prototype",
			content: `<!doctype html>
<html>
<head></head>
<body>
<p id="kit">pending</p>
<p id="react">pending</p>
<p id="runtime">pending</p>
<div id="root"></div>
<script>
(function () {
	document.getElementById("kit").textContent = typeof window.FabricKit;
	document.getElementById("react").textContent = typeof window.React;
	document.getElementById("runtime").textContent = typeof window.fabric;
	var h = window.React.createElement;
	window.ReactDOM.createRoot(document.getElementById("root")).render(
		h(window.FabricKit.Button, { id: "kit-button" }, "Continue")
	);
})();
</script>
</body>
</html>`,
		},
	],
};

export default function PrototypeSandboxCheckPage() {
	if (process.env.NODE_ENV === "production") {
		notFound();
	}

	return (
		<div
			className="mx-auto max-w-4xl p-6"
			data-testid="prototype-check-page"
		>
			<p className="editorial-label">Internal fixture</p>
			<h1 className="font-semibold text-3xl">Prototype sandbox check</h1>
			<div className="mt-6">
				<FrameRenderer frame={FIXTURE} prototype />
			</div>
		</div>
	);
}
