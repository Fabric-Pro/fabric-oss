"use client";

import { useSession } from "@saas/auth/hooks/use-session";
import { prototypeViewOf } from "@saas/prototypes/lib/prototype-view";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useOpenFrameAgent } from "../hooks/use-open-frame-agent";
import { agentContextOfFrame, frameEmbedUrl } from "../lib/frame-tool-types";
import { isUnattendedFrame } from "../lib/strict-sandbox";
import { FrameVizShell } from "./FrameVizShell";

export function FrameViewer({
	frameId,
	organizationId,
}: {
	frameId: string;
	organizationId?: string | null;
}) {
	const { organizationSlug } = useParams<{ organizationSlug: string }>();
	const { user } = useSession();
	const queryClient = useQueryClient();
	const frameQuery = useQuery({
		queryKey: ["frame", frameId, organizationId ?? null],
		queryFn: () =>
			orpcClient.frames.get({
				id: frameId,
				organizationId: organizationId ?? null,
			}),
	});

	const openAgent = useOpenFrameAgent(
		agentContextOfFrame({
			frameId,
			surface: frameQuery.data?.surface,
			projectId: frameQuery.data?.projectId,
		}),
	);

	if (frameQuery.isLoading) {
		return (
			<div className="p-6 text-sm text-muted-foreground">
				Loading frame…
			</div>
		);
	}

	if (
		frameQuery.isError ||
		!frameQuery.data ||
		frameQuery.data.id !== frameId ||
		frameQuery.data.organizationId !== organizationId
	) {
		return (
			<div className="p-6 text-sm text-destructive">Frame not found.</div>
		);
	}

	const frame = frameQuery.data;
	const frameUrl = `/app/${organizationSlug}/frames/${frame.id}`;
	const shareUrl = frame.shareToken
		? `${window.location.origin}/share/frame/${frame.shareToken}`
		: undefined;
	const embedUrl = frameEmbedUrl(frame.id, organizationSlug);

	return (
		<div className="mx-auto max-w-7xl p-6">
			<FrameVizShell
				key={`${frame.id}:${frame.updatedAt}`}
				frameId={frame.id}
				surface={frame.surface}
				runtimeTools={frame.runtimeTools}
				onOpenAgent={openAgent}
				title={frame.title}
				description={frame.description ?? undefined}
				kind={frame.kind}
				contentType={frame.contentType}
				frameDocument={frame.document}
				embedUrl={embedUrl}
				frameUrl={frameUrl}
				shareUrl={shareUrl}
				isPublic={frame.isPublic}
				canManageSharing={frame.userId === user?.id}
				onSharingChanged={() => {
					queryClient.invalidateQueries({
						queryKey: ["frame", frameId, organizationId ?? null],
					});
				}}
				isProjectFrame={Boolean(frame.projectId)}
				interactive={!isUnattendedFrame(frame)}
				prototype={prototypeViewOf({
					sourceRunType: frame.sourceRunType,
					styleSource: frame.document.metadata?.styleSource,
				})}
				organizationId={frame.organizationId ?? null}
			/>
		</div>
	);
}
