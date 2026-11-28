# Hubble core

Low-level utilities shared across applications that require human approval to change. This forms a separation of concerns between low-risk and high-risk code:

- Feature code (i.e. `apps/desktop`) decides what should happen.
- Core utilities handle how it connects to the browser, editor, or desktop environment.
