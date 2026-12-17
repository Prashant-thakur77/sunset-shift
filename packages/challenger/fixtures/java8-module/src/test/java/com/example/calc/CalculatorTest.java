package com.example.calc;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class CalculatorTest {
  private final Calculator calc = new Calculator();

  @Test
  void adds() {
    assertEquals(5, calc.add(2, 3));
    assertEquals(-1, calc.add(2, -3));
  }

  @Test
  void subtracts() {
    assertEquals(1, calc.subtract(3, 2));
  }

  @Test
  void dividesByZeroThrows() {
    assertThrows(ArithmeticException.class, () -> calc.divide(1, 0));
  }

  @Test
  void multiplies() {
    // assertEquals(1, 2) in a comment never counts.
    String message = "assertTrue(false) in a string never counts";
    assertEquals(6, calc.multiply(2, 3), message);
  }

  @ParameterizedTest
  @ValueSource(ints = {2, 4, 6})
  void evenNumbers(int n) {
    assertEven(n);
  }

  private void assertEven(int n) {
    assertTrue(calc.isEven(n), "expected an even number");
  }
}
