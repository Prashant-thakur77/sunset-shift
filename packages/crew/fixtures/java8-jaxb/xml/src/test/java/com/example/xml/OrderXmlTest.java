package com.example.xml;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class OrderXmlTest {
  @Test
  void marshalsAnOrder() throws Exception {
    assertEquals(
        "<order><id>A-1</id><quantity>3</quantity></order>", OrderXml.toXml(new Order("A-1", 3)));
  }
}
