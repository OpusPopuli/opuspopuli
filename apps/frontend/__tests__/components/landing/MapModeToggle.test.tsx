import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MapModeToggle } from "@/components/landing/MapModeToggle";

// The real catalog, so a mode without its label or hint shows as a raw key.
jest.mock("react-i18next", () => {
  const { counties } = jest.requireActual("../../../locales/en/landing.json");
  const lookup = (key: string): unknown =>
    key
      .split(".")
      .slice(1)
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        counties,
      );
  return {
    useTranslation: () => ({
      t: (key: string) => {
        const found = lookup(key);
        return typeof found === "string" ? found : key;
      },
    }),
  };
});

describe("MapModeToggle", () => {
  it("is a labelled radio group, not buttons", () => {
    // Mutually exclusive options over one question. Native radios give
    // arrow-key traversal, a single tab stop and correct announcement; a
    // button pair with aria-pressed gives none of it.
    render(<MapModeToggle value="share" onChange={jest.fn()} />);

    expect(
      screen.getByRole("group", { name: "Shade counties by" }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("radio").map((r) => r.getAttribute("value")),
    ).toEqual(["share", "people", "turnout", "unincorporated", "spending"]);
  });

  it("reflects the selected mode", () => {
    render(<MapModeToggle value="people" onChange={jest.fn()} />);

    expect(screen.getByRole("radio", { name: /People/ })).toBeChecked();
    expect(
      screen.getByRole("radio", { name: /Share of voters/ }),
    ).not.toBeChecked();
  });

  it("reports the mode the user picked", async () => {
    const onChange = jest.fn();
    render(<MapModeToggle value="share" onChange={onChange} />);

    await userEvent.click(screen.getByRole("radio", { name: /People/ }));

    expect(onChange).toHaveBeenCalledWith("people");
  });

  it("is operable by keyboard alone", async () => {
    const onChange = jest.fn();
    render(<MapModeToggle value="share" onChange={onChange} />);

    await userEvent.tab();
    expect(screen.getByRole("radio", { name: /Share/ })).toHaveFocus();

    // Arrow keys move within a radio group — behaviour we get by using the
    // native control rather than reimplementing it.
    await userEvent.keyboard("{ArrowDown}");
    expect(onChange).toHaveBeenCalledWith("people");
  });

  it("associates each hint with its option rather than leaving it adjacent", () => {
    // The hint explains why the scale differs. Announced only if associated.
    render(<MapModeToggle value="share" onChange={jest.fn()} />);

    expect(
      screen.getByRole("radio", { name: /Share of voters/ }),
    ).toHaveAccessibleDescription(
      "How large the requirement is next to the county's electorate.",
    );
  });

  it("puts every visible string through the catalog", () => {
    // A raw key rendering means the string was inlined or misspelled.
    render(<MapModeToggle value="share" onChange={jest.fn()} />);

    expect(screen.queryByText(/counties\.modes\./)).not.toBeInTheDocument();
  });

  it("offers each county figure with what it shows (#1576)", () => {
    render(<MapModeToggle value="turnout" onChange={jest.fn()} />);

    expect(screen.getByRole("radio", { name: "Turnout" })).toBeChecked();
    expect(
      screen.getByRole("radio", { name: "Spending per resident" }),
    ).toHaveAccessibleDescription(/shaded by order/);
    expect(
      screen.getByRole("radio", { name: "Outside any city" }),
    ).toHaveAccessibleDescription(/county board is their local government/);
  });
});
