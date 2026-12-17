package com.example.xml;

import java.lang.reflect.Field;

/**
 * Reads the private backing array of a String by reflection. JDK 8 allows it; JDK 17 refuses
 * setAccessible on a private field of java.lang (strong encapsulation), and its String holds bytes.
 */
public final class Chars {
  private Chars() {}

  public static int backingLength(String text) throws ReflectiveOperationException {
    Field value = String.class.getDeclaredField("value");
    value.setAccessible(true);
    return java.lang.reflect.Array.getLength(value.get(text));
  }
}
