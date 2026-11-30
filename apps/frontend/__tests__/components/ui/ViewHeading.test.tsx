import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import {
  ViewHeading,
  resetViewHeadingForTests,
} from "@/components/ui/ViewHeading";

describe("ViewHeading (plan decision 5)", () => {
  beforeEach(() => resetViewHeadingForTests());

  it("leaves focus alone on the page the browser loaded", () => {
    render(<ViewHeading>First view</ViewHeading>);
    expect(
      screen.getByRole("heading", { name: "First view" }),
    ).not.toHaveFocus();
  });

  it("takes focus when the reader arrives from another view", () => {
    const { unmount } = render(<ViewHeading>First view</ViewHeading>);
    unmount();
    render(<ViewHeading>Second view</ViewHeading>);
    expect(screen.getByRole("heading", { name: "Second view" })).toHaveFocus();
  });

  it("is focusable from script only, not a tab stop", () => {
    render(<ViewHeading>View</ViewHeading>);
    expect(screen.getByRole("heading", { name: "View" })).toHaveAttribute(
      "tabindex",
      "-1",
    );
  });
});
