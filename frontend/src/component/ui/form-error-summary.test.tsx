import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useFormValidation } from "@/hooks/useFormValidation";
import { FormErrorSummary } from "./form-error-summary";
import { FormField, TextInput } from "./form-field";

function TestForm({ onValidSubmit = vi.fn() }: { onValidSubmit?: (values: Record<string, any>) => void }) {
  const {
    values,
    touched,
    errors,
    errorSummary,
    submitAttempted,
    submitCount,
    errorSummaryRef,
    focusField,
    handleSubmit,
    setState,
    setTouched,
  } = useFormValidation({
    initialValues: {
      title: "",
      email: "",
      stake: "",
    },
    validators: {
      title: [(v) => (!String(v).trim() ? "Title is required." : undefined)],
      email: [
        (v) => (!String(v).trim() ? "Email is required." : undefined),
        (v) => (!String(v).includes("@") ? "Enter a valid email address." : undefined),
      ],
      stake: [
        (v) => (!String(v).trim() ? "Stake is required." : undefined),
        (v) => (Number(v) <= 0 ? "Stake must be greater than 0." : undefined),
      ],
    },
    fieldIds: {
      title: "field-title",
      email: "field-email",
      stake: "field-stake",
    },
    fieldLabels: {
      title: "Title",
      email: "Email",
      stake: "Stake",
    },
  });

  return (
    <form onSubmit={handleSubmit(onValidSubmit)} noValidate>
      <FormErrorSummary
        errors={errorSummary}
        visible={submitAttempted}
        focusTrigger={submitCount}
        summaryRef={errorSummaryRef}
        onItemClick={focusField}
      />

      <FormField label="Title" error={errors.title} touched={touched.title}>
        <TextInput
          id="field-title"
          name="title"
          aria-label="Title"
          value={values.title}
          onChange={(e) => setState("title", e.target.value)}
          onBlur={() => setTouched("title", true)}
          error={errors.title}
          touched={touched.title}
        />
      </FormField>

      <FormField label="Email" error={errors.email} touched={touched.email}>
        <TextInput
          id="field-email"
          name="email"
          aria-label="Email"
          value={values.email}
          onChange={(e) => setState("email", e.target.value)}
          onBlur={() => setTouched("email", true)}
          error={errors.email}
          touched={touched.email}
        />
      </FormField>

      <FormField label="Stake" error={errors.stake} touched={touched.stake}>
        <TextInput
          id="field-stake"
          name="stake"
          aria-label="Stake"
          value={values.stake}
          onChange={(e) => setState("stake", e.target.value)}
          onBlur={() => setTouched("stake", true)}
          error={errors.stake}
          touched={touched.stake}
        />
      </FormField>

      <button type="submit">Submit</button>
    </form>
  );
}

describe("FormErrorSummary with useFormValidation", () => {
  it("renders a summary of all errors and moves focus to the summary on failed submit", async () => {
    const onValidSubmit = vi.fn();
    render(<TestForm onValidSubmit={onValidSubmit} />);

    // Hidden before submit
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /submit/i }));

    const summary = await screen.findByRole("alert");
    expect(summary).toBeInTheDocument();
    expect(onValidSubmit).not.toHaveBeenCalled();

    // Summary contains links for every invalid field
    const links = within(summary).getAllByRole("link");
    expect(links).toHaveLength(3);
    expect(links[0]).toHaveTextContent("Title: Title is required.");
    expect(links[0]).toHaveAttribute("href", "#field-title");
    expect(links[1]).toHaveTextContent("Email: Email is required.");
    expect(links[1]).toHaveAttribute("href", "#field-email");
    expect(links[2]).toHaveTextContent("Stake: Stake is required.");
    expect(links[2]).toHaveAttribute("href", "#field-stake");

    // Focus moves to the error summary container on failed submit
    await waitFor(() => {
      expect(summary).toHaveFocus();
    });
  });

  it("focuses the corresponding field when a summary item is clicked", async () => {
    render(<TestForm />);

    fireEvent.click(screen.getByRole("button", { name: /submit/i }));

    const summary = await screen.findByRole("alert");
    const emailLink = within(summary).getByRole("link", {
      name: /email: email is required/i,
    });

    fireEvent.click(emailLink);

    expect(screen.getByRole("textbox", { name: /email/i })).toHaveFocus();
  });

  it("removes a field from the summary when fixed and hides the summary once all errors are resolved", async () => {
    const onValidSubmit = vi.fn();
    render(<TestForm onValidSubmit={onValidSubmit} />);

    fireEvent.click(screen.getByRole("button", { name: /submit/i }));

    const summary = await screen.findByRole("alert");
    expect(within(summary).getAllByRole("link")).toHaveLength(3);

    // Fix Title -> removed from summary and field-level error cleared
    fireEvent.change(screen.getByRole("textbox", { name: /title/i }), {
      target: { value: "Will BTC exceed $100k?" },
    });

    expect(
      within(summary).queryByRole("link", { name: /title/i }),
    ).not.toBeInTheDocument();
    expect(within(summary).getAllByRole("link")).toHaveLength(2);
    expect(screen.queryByText("Title is required.")).not.toBeInTheDocument();

    // Fix Email & Stake -> summary disappears completely
    fireEvent.change(screen.getByRole("textbox", { name: /email/i }), {
      target: { value: "trader@insightarena.io" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: /stake/i }), {
      target: { value: "50" },
    });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Submitting now succeeds
    fireEvent.click(screen.getByRole("button", { name: /submit/i }));
    await waitFor(() => {
      expect(onValidSubmit).toHaveBeenCalledWith({
        title: "Will BTC exceed $100k?",
        email: "trader@insightarena.io",
        stake: "50",
      });
    });
  });
});
