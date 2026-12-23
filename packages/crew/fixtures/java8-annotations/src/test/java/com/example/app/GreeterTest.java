package com.example.app;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

import javax.annotation.PostConstruct;
import org.junit.jupiter.api.Test;

class GreeterTest {
  @Test
  void greetsAfterInit() {
    Greeter greeter = new Greeter();
    greeter.init();
    assertEquals("hello, crew", greeter.greet("crew"));
  }

  @Test
  void initCarriesTheAnnotation() throws NoSuchMethodException {
    assertNotNull(Greeter.class.getMethod("init").getAnnotation(PostConstruct.class));
  }
}
