import type { AttachmentKind } from "../../shared/types";

/** A file in flight to storage, tagged with the section it was added from. */
export interface PendingUpload {
  file: File;
  kind: AttachmentKind;
}
