package com.example.calc;

/** Integer arithmetic for the frozen-oracle fixture. */
public class Calculator {
  public int add(int a, int b) {
    return a + b;
  }

  public int subtract(int a, int b) {
    return a - b;
  }

  public int multiply(int a, int b) {
    return a * b;
  }

  public int divide(int a, int b) {
    if (b == 0) {
      throw new ArithmeticException("division by zero");
    }
    return a / b;
  }

  public boolean isEven(int n) {
    return n % 2 == 0;
  }
}
