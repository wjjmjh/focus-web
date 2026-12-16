import { MoreHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  archiveProject,
  createProject,
  deleteProject,
  updateProject,
} from "../../services/projectService";
import { ConfirmDialog, Dialog } from "../../shared/components/Dialog";
import type { Project } from "../../shared/types";
import { reportError } from "../../store/uiStore";
import { TagListEditor } from "../tasks/TagPicker";
import { PROJECT_COLORS } from "./projectColors";
import { IconCropDialog } from "./IconCropDialog";
import { ProjectIcon } from "./ProjectIcon";
import { isIconImage, loadIconImage, type IconSource } from "./projectIcon";


export function ProjectMenu({ project }: { project: Project }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onClick);
    return () => window.removeEventListener("mousedown", onClick);
  }, [open]);

  const archive = async () => {
    try {
      await archiveProject(project.id);
      navigate("/");
    } catch (err) {
      reportError(err, "The project could not be archived.");
    }
  };

  const remove = async () => {
    try {
      await deleteProject(project.id);
      navigate("/");
    } catch (err) {
      reportError(err, "The project could not be deleted.");
    }
  };

  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Project menu"
        className="rounded-lg p-1.5 text-zinc-500 hover:bg-white/5"
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {open && (
        <div className="absolute z-30 mt-1 w-44 rounded-lg border border-edge bg-card py-1 shadow-lg">
          <MenuItem
            label="Edit project"
            onClick={() => {
              setOpen(false);
              setEditing(true);
            }}
          />
          <MenuItem
            label="Archive project"
            onClick={() => {
              setOpen(false);
              void archive();
            }}
          />
          <MenuItem
            label="Delete project"
            destructive
            onClick={() => {
              setOpen(false);
              setConfirmingDelete(true);
            }}
          />
        </div>
      )}
      {editing && <ProjectDialog project={project} onClose={() => setEditing(false)} />}
      {confirmingDelete && (
        <ConfirmDialog
          title="Delete project?"
          body={`"${project.name}" and all of its tasks, focus history and attachments will be permanently deleted. This cannot be undone.`}
          confirmLabel="Delete project"
          destructive
          onConfirm={() => {
            setConfirmingDelete(false);
            void remove();
          }}
          onCancel={() => setConfirmingDelete(false)}
        />
      )}
    </div>
  );
}

function MenuItem({
  label,
  onClick,
  destructive,
}: {
  label: string;
  onClick: () => void;
  destructive?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`block w-full px-3 py-1.5 text-left text-sm hover:bg-white/5 ${
        destructive ? "text-red-400" : "text-zinc-300"
      }`}
    >
      {label}
    </button>
  );
}

/** Create (no `project`) or edit (with `project`) dialog for a project. */
export function ProjectDialog({
  project,
  onClose,
  onSaved,
}: {
  project?: Project;
  onClose: () => void;
  onSaved?: (project: Project) => void;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [icon, setIcon] = useState(project?.icon ?? "");
  const iconFileRef = useRef<HTMLInputElement>(null);
  const [cropSource, setCropSource] = useState<IconSource | null>(null);
  const [color, setColor] = useState(project?.color ?? PROJECT_COLORS[0]);
  const [tagIds, setTagIds] = useState<string[]>(project?.tagIds ?? []);

  const save = async () => {
    if (!name.trim()) return;
    const patch = {
      name: name.trim(),
      description: description.trim() || undefined,
      icon: icon.trim() || undefined,
      color,
      tagIds,
    };
    try {
      if (project) {
        await updateProject(project.id, patch);
        onClose();
        onSaved?.({ ...project, ...patch });
      } else {
        const created = await createProject(patch.name, patch);
        onClose();
        onSaved?.(created);
      }
    } catch (err) {
      reportError(err, "The project could not be saved.");
    }
  };

  return (
    <Dialog title={project ? "Edit project" : "New project"} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-3"
      >
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-zinc-400">Name</span>
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={500}
            className="w-full rounded-lg border border-edge px-3 py-2 text-sm outline-none focus:border-emerald-500/60"
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-zinc-400">Description</span>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            maxLength={100000}
            className="w-full rounded-lg border border-edge px-3 py-2 text-sm outline-none focus:border-emerald-500/60"
          />
        </label>
        <div className="text-sm">
          <span className="mb-1 block font-medium text-zinc-400">Icon</span>
          <div className="flex items-center gap-2">
            {isIconImage(icon) ? (
              <ProjectIcon icon={icon} className="h-9 w-9 rounded-lg" />
            ) : (
              <input
                value={icon}
                onChange={(e) => setIcon(e.target.value)}
                maxLength={4}
                placeholder="emoji"
                className="w-20 rounded-lg border border-edge px-3 py-2 text-sm outline-none focus:border-emerald-500/60"
              />
            )}
            <button
              type="button"
              onClick={() => iconFileRef.current?.click()}
              className="rounded-lg border border-edge px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-white/5"
            >
              {isIconImage(icon) ? "Change image" : "Use an image"}
            </button>
            {icon && (
              <button
                type="button"
                onClick={() => setIcon("")}
                className="rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-500 hover:bg-white/5 hover:text-zinc-300"
              >
                Remove
              </button>
            )}
            <input
              ref={iconFileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                loadIconImage(file).then(setCropSource, (err) =>
                  reportError(err, "That image could not be used as an icon."),
                );
              }}
            />
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            An emoji or a small picture; pictures are cropped square.
          </p>
          {cropSource && (
            <IconCropDialog
              source={cropSource}
              name={name.trim() || "Project name"}
              onCancel={() => {
                URL.revokeObjectURL(cropSource.url);
                setCropSource(null);
              }}
              onSave={(dataUrl) => {
                setIcon(dataUrl);
                URL.revokeObjectURL(cropSource.url);
                setCropSource(null);
              }}
            />
          )}
        </div>
        <div className="text-sm">
          <span className="mb-1 block font-medium text-zinc-400">Tags</span>
          <TagListEditor tagIds={tagIds} onChange={setTagIds} />
        </div>
        <div className="text-sm">
          <span className="mb-1 block font-medium text-zinc-400">Colour</span>
          <div className="flex gap-2">
            {PROJECT_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Colour ${c}`}
                onClick={() => setColor(c)}
                className={`h-6 w-6 rounded-full ${color === c ? "ring-2 ring-offset-2 ring-zinc-400" : ""}`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 hover:bg-white/5"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!name.trim()}
            className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300 disabled:opacity-50"
          >
            {project ? "Save" : "Create"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
