package com.example.calc;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;

import org.junit.Test;

public class LegacyCalculatorTest {
  @Test
  public void addsLegacy() {
    assertEquals(4, new Calculator().add(2, 2));
  }

  @Test(expected = ArithmeticException.class)
  public void dividesByZero() {
    new Calculator().divide(1, 0);
  }

  @Test
  public void oddIsNotEven() {
    assert !new Calculator().isEven(3);
    assertFalse(new Calculator().isEven(3));
  }
}
