import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useFileDrop } from "../useFileDrop";

function Zone({ onFiles }: { onFiles: (files: File[]) => void }) {
  const { dragging, dropProps } = useFileDrop(onFiles);
  return (
    <div data-testid="zone" {...dropProps}>
      <span data-testid="child">{dragging ? "dragging" : "idle"}</span>
    </div>
  );
}

const fileTransfer = (files: File[] = []) => ({ types: ["Files"], files, dropEffect: "none" });
const textTransfer = () => ({ types: ["text/plain"], files: [], dropEffect: "none" });

describe("useFileDrop", () => {
  it("tracks file drags across child elements without flicker and delivers dropped files", () => {
    const onFiles = vi.fn();
    render(<Zone onFiles={onFiles} />);
    const zone = screen.getByTestId("zone");
    const child = screen.getByTestId("child");

    fireEvent.dragEnter(zone, { dataTransfer: fileTransfer() });
    expect(child).toHaveTextContent("dragging");
    // Moving onto a child fires enter(child) then leave(zone): still dragging.
    fireEvent.dragEnter(child, { dataTransfer: fileTransfer() });
    fireEvent.dragLeave(zone, { dataTransfer: fileTransfer() });
    expect(child).toHaveTextContent("dragging");

    const file = new File(["hi"], "note.txt", { type: "text/plain" });
    fireEvent.drop(child, { dataTransfer: fileTransfer([file]) });
    expect(onFiles).toHaveBeenCalledWith([file]);
    expect(child).toHaveTextContent("idle");
  });

  it("clears the dragging state when the drag leaves entirely", () => {
    render(<Zone onFiles={() => {}} />);
    const zone = screen.getByTestId("zone");
    fireEvent.dragEnter(zone, { dataTransfer: fileTransfer() });
    fireEvent.dragLeave(zone, { dataTransfer: fileTransfer() });
    expect(screen.getByTestId("child")).toHaveTextContent("idle");
  });

  it("ignores drags that do not carry files", () => {
    const onFiles = vi.fn();
    render(<Zone onFiles={onFiles} />);
    const zone = screen.getByTestId("zone");
    fireEvent.dragEnter(zone, { dataTransfer: textTransfer() });
    expect(screen.getByTestId("child")).toHaveTextContent("idle");
    fireEvent.drop(zone, { dataTransfer: textTransfer() });
    expect(onFiles).not.toHaveBeenCalled();
  });
});
