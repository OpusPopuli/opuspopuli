import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import {
  ViewHeading,
  resetViewHeadingForTests,
} from "@/components/ui/ViewHeading";

describe("ViewHeading (plan decision 5)", () => {
  beforeEach(() => resetViewHeadingForTests());

  it("leaves focus alone while the page loads", () => {
    render(<ViewHeading>First view</ViewHeading>);
    expect(
      screen.getByRole("heading", { name: "First view" }),
    ).not.toHaveFocus();
  });

  it("stays put however many times it mounts without the reader acting", () => {
    // React's development double-run, or data arriving and re-rendering.
    render(<ViewHeading>One</ViewHeading>).unmount();
    render(<ViewHeading>Two</ViewHeading>);
    expect(screen.getByRole("heading", { name: "Two" })).not.toHaveFocus();
  });

  it("takes focus when a click brought the view", () => {
    fireEvent.pointerDown(document.body);
    render(<ViewHeading>Opened view</ViewHeading>);
    expect(screen.getByRole("heading", { name: "Opened view" })).toHaveFocus();
  });

  it("takes focus when a key brought the view", () => {
    fireEvent.keyDown(document.body, { key: "Enter" });
    render(<ViewHeading>Opened view</ViewHeading>);
    expect(screen.getByRole("heading", { name: "Opened view" })).toHaveFocus();
  });

  it("is focusable from script only, not a tab stop", () => {
    render(<ViewHeading>View</ViewHeading>);
    expect(screen.getByRole("heading", { name: "View" })).toHaveAttribute(
      "tabindex",
      "-1",
    );
  });
});
